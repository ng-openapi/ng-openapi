import { Project } from "ts-morph";
import * as path from "path";
import {
    camelCase,
    describeOperation,
    DuplicateGeneratedNameError,
    groupOperationsByController,
    GeneratorConfig,
    IPluginGenerator,

    pascalCase,
    NormalizedOperation,
    NormalizedSpec,
    PluginGeneratorContext,
    ZOD_PLUGIN_GENERATOR_HEADER_COMMENT,
} from "@ng-openapi/shared";
import { ZodComponentSchemas } from "./zod-component-schemas";
import { ZodSchemaGenerator } from "./zod-schema.generator";
import { ZodIndexGenerator } from "./zod-index.generator";
import { ZodPluginOptions } from "./utils/types";
import { DEFAULT_OPTIONS } from "./utils/default-options";

/** Base name of the file, next to the `*.validator.ts` files, that holds the component schemas. */
const COMPONENT_SCHEMAS_FILE = "schemas";

export class ZodGenerator implements IPluginGenerator {
    private project: Project;
    private spec: NormalizedSpec;
    private config: GeneratorConfig;
    private options: ZodPluginOptions;
    private components: ZodComponentSchemas;
    private indexGenerator: ZodIndexGenerator;
    private readonly onWarning?: (message: string) => void;

    constructor(context: PluginGeneratorContext, options?: ZodPluginOptions) {
        this.config = context.config;
        this.project = context.project;
        this.spec = context.spec;
        this.onWarning = context.onWarning;
        this.options = { ...DEFAULT_OPTIONS, ...options };

        this.components = new ZodComponentSchemas(context.spec, this.onWarning);
        this.indexGenerator = new ZodIndexGenerator(context.project);
    }

    async generate(outputRoot: string) {
        const outputDir = path.join(outputRoot, "validators");
        const paths = this.spec.operations;

        if (paths.length === 0) {
            this.onWarning?.("No API paths found in the specification");
            return;
        }

        const controllerGroups = groupOperationsByController(paths, this.onWarning);

        // Operation names are checked across the whole run, not per file: the
        // validators barrel re-exports every file with `export *`, so two
        // controllers producing one name drop a symbol just as silently as two
        // operations in one file would.
        this.assertDistinctOperationNames(controllerGroups);

        for (const [validatorName, operations] of Object.entries(controllerGroups)) {
            this.generateValidatorFile(validatorName, operations, outputDir);
        }
        this.generateComponentSchemasFile(outputDir);

        this.indexGenerator.generateIndex(outputRoot);
    }

    private assertDistinctOperationNames(controllerGroups: Record<string, NormalizedOperation[]>): void {
        const byName = new Map<string, NormalizedOperation[]>();
        for (const operations of Object.values(controllerGroups)) {
            for (const operation of operations) {
                const name = this.getOperationName(operation);
                const existing = byName.get(name);
                if (existing) {
                    existing.push(operation);
                } else {
                    byName.set(name, [operation]);
                }
            }
        }

        const collisions = [...byName.entries()].filter(([, operations]) => operations.length > 1);
        if (collisions.length === 0) {
            return;
        }

        // Report the operations, not the generated `const`s: the operationId is
        // what the user has to change.
        const detail = collisions
            .map(([name, operations]) => `"${name}" from ${operations.map(describeOperation).join(" and ")}`)
            .join("; ");
        throw new DuplicateGeneratedNameError(
            `Operations map to the same zod validator name: ${detail}. ` +
                `Ensure each operationId maps to a unique name.`,
            collisions.map(([name]) => name),
            collisions.flatMap(([, operations]) => operations),
        );
    }

    private generateValidatorFile(validatorName: string, operations: NormalizedOperation[], outputDir: string) {
        const fileName = `${camelCase(validatorName)}.validator.ts`;
        const filePath = path.join(outputDir, fileName);

        const sourceFile = this.project.createSourceFile(filePath, "", { overwrite: true });

        const schemaGenerator = new ZodSchemaGenerator(this.config, this.options, this.components);
        const statements = operations.flatMap((operation) =>
            this.generateOperationValidators(schemaGenerator, operation),
        );

        if (statements.length > 0) {
            sourceFile.addImportDeclaration({ namedImports: ["z"], moduleSpecifier: "zod" });
            const importedSchemas = schemaGenerator.importedSchemas;
            if (importedSchemas.length > 0) {
                sourceFile.addImportDeclaration({
                    namedImports: importedSchemas,
                    moduleSpecifier: `./${COMPONENT_SCHEMAS_FILE}`,
                });
            }
            sourceFile.addStatements(statements);
            sourceFile.formatText();
            // Add header comment
            sourceFile.insertText(0, ZOD_PLUGIN_GENERATOR_HEADER_COMMENT(validatorName));
        } else {
            // Nothing to validate for this controller: drop the file from the
            // Project so it neither reaches the index nor filesWritten
            this.project.removeSourceFile(sourceFile);
        }
    }

    /**
     * The component schemas the validators refer to. Not part of the validators
     * index: which variants exist, and under which names, follows from the
     * plugin options and is not an API to import from.
     */
    private generateComponentSchemasFile(outputDir: string): void {
        if (this.components.statements.length === 0) {
            return;
        }

        const filePath = path.join(outputDir, `${COMPONENT_SCHEMAS_FILE}.ts`);
        const sourceFile = this.project.createSourceFile(filePath, "", { overwrite: true });
        sourceFile.addImportDeclaration({ namedImports: ["z"], moduleSpecifier: "zod" });
        sourceFile.addStatements(this.components.statements);
        sourceFile.formatText();
        sourceFile.insertText(0, ZOD_PLUGIN_GENERATOR_HEADER_COMMENT("components"));
    }

    private generateOperationValidators(schemaGenerator: ZodSchemaGenerator, operation: NormalizedOperation): string[] {
        const operationName = this.getOperationName(operation);
        const statements: string[] = [];

        // Generate parameter validators
        if (this.shouldGenerate("param") || this.shouldGenerate("query") || this.shouldGenerate("header")) {
            const params = this.generateParameterValidators(schemaGenerator, operation, operationName);
            if (params.length > 0) {
                statements.push(...params);
            }
        }

        // Generate body validator
        if (this.shouldGenerate("body") && operation.requestBody) {
            const bodyValidators = schemaGenerator.generateBodyValidator(operation, operationName);
            if (bodyValidators.length > 0) {
                statements.push(...bodyValidators);
            }
        }

        // Generate response validators
        if (this.shouldGenerate("response")) {
            const responseValidators = schemaGenerator.generateResponseValidators(operation, operationName);
            if (responseValidators.length > 0) {
                statements.push(...responseValidators);
            }
        }

        return statements;
    }

    private generateParameterValidators(
        schemaGenerator: ZodSchemaGenerator,
        operation: NormalizedOperation,
        operationName: string,
    ): string[] {
        const statements: string[] = [];

        // Group parameters by type
        const pathParams = operation.parameters?.filter((p) => p.in === "path") || [];
        // From the IR, not the raw list: it also holds the properties of a
        // form-encoded `in: querystring` parameter, which are sent the same way.
        const queryParams = operation.queryParams;
        const headerParams = operation.parameters?.filter((p) => p.in === "header") || [];

        // Generate path params validator
        if (pathParams.length > 0 && this.shouldGenerate("param")) {
            const validator = schemaGenerator.generateParametersValidator(
                pathParams,
                operationName,
                "Params",
            );
            if (validator) {
                statements.push(validator);
            }
        }

        // Generate query params validator
        if (queryParams.length > 0 && this.shouldGenerate("query")) {
            const validator = schemaGenerator.generateParametersValidator(
                queryParams,
                operationName,
                "QueryParams",
            );
            if (validator) {
                statements.push(validator);
            }
        }

        // Generate header params validator
        if (headerParams.length > 0 && this.shouldGenerate("header")) {
            const validator = schemaGenerator.generateParametersValidator(
                headerParams,
                operationName,
                "Headers",
            );
            if (validator) {
                statements.push(validator);
            }
        }

        return statements;
    }

    private shouldGenerate(type: "param" | "query" | "header" | "body" | "response"): boolean {
        return this.options.generate?.[type] ?? DEFAULT_OPTIONS.generate![type]!;
    }

    private getOperationName(operation: NormalizedOperation): string {
        if (operation.operationId) {
            return camelCase(operation.operationId);
        }

        // Generate name from method and path
        const method = pascalCase(operation.method.toLowerCase());
        const pathParts = operation.path
            .split("/")
            .filter((p) => p && !p.startsWith("{"))
            .map((p) => pascalCase(p));

        return camelCase(`${pathParts.join("")}${method}`);
    }
}
