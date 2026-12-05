import { Project, Scope, SourceFile } from "ts-morph";
import {
    camelCase,
    describeOperation,
    quoteLiteral,
    effectiveClientName,
    emitDateReviver,
    emitMissingImports,
    emitServiceDecorator,
    GeneratorConfig,
    getBasePathTokenName,
    getClientContextTokenName,
    getInterceptorsTokenName,
    getModelTypeNames,
    getResourceClassName,
    groupOperationsByController,
    assertDistinctMemberNames,
    reservedMemberCollision,
    resolveArgumentNames,
    revivesDates,
    RESOURCE_ARGUMENT_PROFILE,
    HTTP_RESOURCE_GENERATOR_HEADER_COMMENT,
    IPluginGenerator,
    NormalizedOperation,
    NormalizedSpec,
    PluginGeneratorContext,
} from "@ng-openapi/shared";
import * as path from "path";
import { HttpResourceMethodGenerator } from "./http-resource-method.generator";
import { HttpResourceIndexGenerator } from "./http-resource-index.generator";

/**
 * The methods that become resources: the safe, idempotent reads. An
 * httpResource re-sends its request whenever a signal it read changes, which
 * is only sound for a request that changes nothing on the server — GET, and
 * QUERY, the read that carries its input in a body (Angular 22.3+). A method
 * declared under `additionalOperations` is never one: nothing in the spec
 * says whether COPY or a custom method is safe to repeat.
 */
const RESOURCE_METHODS: ReadonlySet<string> = new Set(["GET", "QUERY"]);

export class HttpResourceGenerator implements IPluginGenerator {
    private project: Project;
    private spec: NormalizedSpec;
    private config: GeneratorConfig;
    private methodGenerator: HttpResourceMethodGenerator;
    private indexGenerator: HttpResourceIndexGenerator;
    private readonly modelNames: ReadonlySet<string>;
    private readonly onWarning?: (message: string) => void;

    constructor(context: PluginGeneratorContext) {
        this.config = context.config;
        this.project = context.project;
        this.spec = context.spec;
        this.onWarning = context.onWarning;
        this.indexGenerator = new HttpResourceIndexGenerator(context.project, context.config.options.naming?.resources);
        this.methodGenerator = new HttpResourceMethodGenerator(context.config);
        this.modelNames = getModelTypeNames(context.spec.definitions, context.config.options.naming?.models);
    }

    async generate(outputRoot: string) {
        const outputDir = path.join(outputRoot, "resources");
        const readable = this.spec.operations.filter((operation) => RESOURCE_METHODS.has(operation.method));
        // A resource holds one value at a time; a streamed response is a
        // series of them. It has a service method instead.
        const paths = readable.filter((operation) => !operation.responseSequence?.itemSchema);
        for (const operation of readable) {
            if (operation.responseSequence?.itemSchema) {
                this.onWarning?.(
                    `No resource is generated for ${describeOperation(operation)}: its response is a stream of ` +
                        "items, and an httpResource holds one value, not a series. " +
                        (this.config.options.generateServices === false
                            ? "Enable `generateServices` to get it as a service method that emits each item."
                            : "Use the generated service method, which emits each item as it arrives."),
                );
            }
        }

        if (paths.length === 0) {
            this.onWarning?.("No API paths found in the specification");
            return;
        }

        const controllerGroups = groupOperationsByController(paths, this.onWarning);

        await Promise.all(
            // Must return the promise: without it Promise.all awaits [undefined],
            // and a generateServiceFile rejection escapes as an unhandled
            // rejection while generation reports success.
            Object.entries(controllerGroups).map(([controllerName, operations]) =>
                this.generateServiceFile(controllerName, operations, outputDir),
            ),
        );

        this.indexGenerator.generateIndex(outputRoot);
    }

    private async generateServiceFile(controllerName: string, operations: NormalizedOperation[], outputDir: string) {
        const fileName = `${camelCase(controllerName)}.resource.ts`;
        const filePath = path.join(outputDir, fileName);

        const sourceFile = this.project.createSourceFile(filePath, "", { overwrite: true });
        this.addServiceClass(sourceFile, controllerName, operations);
        emitMissingImports(sourceFile, { names: this.modelNames, moduleSpecifier: "../models" }, this.onWarning);
        sourceFile.formatText();
        sourceFile.insertText(
            0,
            HTTP_RESOURCE_GENERATOR_HEADER_COMMENT(
                getResourceClassName(controllerName, this.config.options.naming?.resources),
            ),
        );
    }

    private addServiceClass(sourceFile: SourceFile, controllerName: string, operations: NormalizedOperation[]): void {
        const className = getResourceClassName(controllerName, this.config.options.naming?.resources);
        const basePathTokenName = getBasePathTokenName(this.config.clientName);
        const clientContextTokenName = getClientContextTokenName(this.config.clientName);
        const serviceDecorator = emitServiceDecorator(this.config.options);
        // Only a class that parses a sequential JSON response with dates to convert.
        const dateReviver = operations.some((operation) => revivesDates(operation, this.config))
            ? emitDateReviver(getInterceptorsTokenName(this.config.clientName))
            : undefined;

        sourceFile.addImportDeclarations([
            {
                namedImports: [
                    "HttpContext",
                    "HttpContextToken",
                    "HttpHeaders",
                    "HttpParams",
                    "httpResource",
                    "HttpResourceOptions",
                    "HttpResourceRef",
                    "HttpResourceRequest",
                ],
                moduleSpecifier: "@angular/common/http",
            },
            {
                namedImports: ["inject", serviceDecorator.namedImport, "Signal"],
                moduleSpecifier: "@angular/core",
            },
            {
                namedImports: [
                    basePathTokenName,
                    clientContextTokenName,
                    ...(dateReviver ? [getInterceptorsTokenName(this.config.clientName)] : []),
                ],
                moduleSpecifier: "../tokens",
            },
            {
                namedImports: ["HttpParamsBuilder"],
                moduleSpecifier: "../utils/http-params-builder",
            },
            ...(dateReviver
                ? [{ namedImports: ["DateInterceptor"], moduleSpecifier: "../utils/date-transformer" }]
                : []),
        ]);

        const serviceClass = sourceFile.addClass({
            name: className,
            isExported: true,
            decorators: [serviceDecorator.decorator],
        });

        serviceClass.addProperty({
            name: "basePath",
            type: "string",
            scope: Scope.Private,
            isReadonly: true,
            initializer: `inject(${basePathTokenName})`,
        });

        serviceClass.addProperty({
            name: "clientContextToken",
            type: "HttpContextToken<string>",
            scope: Scope.Private,
            isReadonly: true,
            initializer: clientContextTokenName,
        });

        if (dateReviver) {
            serviceClass.addProperty({
                name: dateReviver.propertyName,
                scope: Scope.Private,
                isReadonly: true,
                initializer: dateReviver.propertyInitializer,
            });
            serviceClass.addMethod({
                name: dateReviver.methodName,
                scope: Scope.Private,
                docs: [dateReviver.methodDocs],
                typeParameters: ["T"],
                parameters: [{ name: "value", type: "T" }],
                returnType: "T",
                statements: dateReviver.methodStatements,
            });
        }

        // Add the helper method for creating context with client ID
        serviceClass.addMethod({
            name: "createContextWithClientId",
            scope: Scope.Private,
            parameters: [
                {
                    name: "existingContext",
                    type: "HttpContext",
                    hasQuestionToken: true,
                },
            ],
            returnType: "HttpContext",
            statements: `const context = existingContext || new HttpContext();
return context.set(this.clientContextToken, ${quoteLiteral(effectiveClientName(this.config.clientName))});`,
        });

        // Generate methods for each operation
        operations.forEach((operation) => {
            const { renamed, merged } = resolveArgumentNames(operation, this.config, RESOURCE_ARGUMENT_PROFILE);
            for (const { source, identifier } of renamed) {
                this.onWarning?.(
                    `Parameter "${source}" of ${describeOperation(operation)} is exposed as "${identifier}" — ` +
                        `its natural name is already taken by another parameter or by the resource method itself.`,
                );
            }
            for (const wireName of merged) {
                this.onWarning?.(
                    `Parameter "${wireName}" of ${describeOperation(operation)} is declared in more than one ` +
                        `location; they collapse into one argument, so the first declaration's type wins and ` +
                        `the same value is sent for both.`,
                );
            }
            const collision = reservedMemberCollision(operation, this.config);
            if (collision) {
                this.onWarning?.(
                    `Operation ${describeOperation(operation)} would be named "${collision.from}", which the generated ` +
                        `class already binds — it is emitted as "${collision.to}". ${collision.remedy}`,
                );
            }
            this.methodGenerator.addResourceMethod(serviceClass, operation);
        });

        assertDistinctMemberNames(serviceClass, className, operations, (op) =>
            this.methodGenerator.generateMethodName(op),
        );
    }
}
