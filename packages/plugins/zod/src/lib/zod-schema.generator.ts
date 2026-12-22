import {
    camelCase,
    CONTENT_TYPES,
    TypeMappingConfig,
    Parameter,
    pascalCase,
    emitObjectKey,
    NormalizedOperation,
    PathInfo,
    SwaggerDefinition,
} from "@ng-openapi/shared";
import { ZodSchemaBuilder } from "./zod-schema.builder";
import { ZodComponentSchemas } from "./zod-component-schemas";
import { BuildOptions, ZodPluginOptions } from "./utils/types";
import { isReferenceObject } from "./utils/is-reference-object";
export class ZodSchemaGenerator {
    private options: ZodPluginOptions;
    private components: ZodComponentSchemas;
    private schemaBuilder: ZodSchemaBuilder;
    constructor(config: TypeMappingConfig, options: ZodPluginOptions, components: ZodComponentSchemas) {
        this.options = options;
        this.components = components;
        this.schemaBuilder = new ZodSchemaBuilder(config, options, components);
    }

    /** The component consts the validators generated so far refer to. */
    get importedSchemas(): string[] {
        return [...this.schemaBuilder.importedSchemas].sort();
    }

    generateParametersValidator(parameters: Parameter[], operationName: string, suffix: string): string {
        // A Map, not an object literal: wire names are untrusted spec text, and
        // `properties["__proto__"] = …` hits the prototype setter and creates no
        // own property, silently dropping the parameter from the schema.
        const properties = new Map<string, string>();
        const requiredFields: string[] = [];
        for (const param of parameters) {
            const zodSchema = this.schemaBuilder.buildSchema(
                this.parameterSchema(param),
                camelCase(`${operationName}-${param.name}`),
                {
                    required: param.required || false,
                    coerce: this.shouldCoerce(param.in as "path" | "query" | "header"),
                    strict: this.isStrict(param.in as "path" | "query" | "header"),
                },
            );
            properties.set(param.name, zodSchema);
            if (param.required) {
                requiredFields.push(param.name);
            }
        }
        return this.generateObjectValidator(operationName + suffix, properties);
    }
    generateBodyValidator(operation: NormalizedOperation, operationName: string): string[] {
        const statements: string[] = [];
        if (!operation.requestBody) {
            return statements;
        }
        // The schema of the body the operation sends — not of another one it
        // also declares. A JSON body is described under its content key,
        // whatever that is (`application/merge-patch+json`); a multipart form
        // by the schema the normalizer already resolved, also when it lists
        // no fields to send (`isMultipart`, not `bodyKind`): the schema still
        // describes the form. A urlencoded, text or binary body has no
        // validator.
        const declared =
            operation.bodyKind === "json"
                ? operation.requestBody.content?.[operation.bodyContentKey ?? CONTENT_TYPES.JSON]?.schema
                : operation.isMultipart
                  ? operation.formDataSchema
                  : undefined;
        if (!declared) {
            return statements;
        }
        return this.generateValueValidator(declared, `${operationName}Body`, {
            required: true,
            coerce: this.shouldCoerce("body"),
            strict: this.isStrict("body"),
            removeReadOnly: true,
        });
    }
    generateResponseValidators(operation: PathInfo, operationName: string): string[] {
        const statements: string[] = [];
        if (!operation.responses) {
            return statements;
        }
        const responsesToGenerate = Object.entries(operation.responses);
        for (const [statusCode, response] of responsesToGenerate) {
            if (!response) continue;
            const content = response.content?.[CONTENT_TYPES.JSON];
            if (!content?.schema) continue;
            const responseName = statusCode ? `${operationName}${statusCode}Response` : `${operationName}Response`;
            statements.push(
                ...this.generateValueValidator(content.schema, responseName, {
                    required: true,
                    coerce: this.shouldCoerce("response"),
                    strict: this.isStrict("response"),
                }),
            );
        }
        return statements;
    }
    /** The validator of a body or a response. An array gets one for its items as well. */
    private generateValueValidator(
        declared: SwaggerDefinition | { $ref: string },
        name: string,
        buildOptions: BuildOptions,
    ): string[] {
        const statements: string[] = [];
        const schema = this.resolveSchema(declared);
        let validator: string;
        if (schema.type === "array" && schema.items) {
            const item = this.schemaBuilder.buildSchema(schema.items as SwaggerDefinition, `${name}Item`, buildOptions);
            statements.push(`export const ${name}Item = ${item};`);
            validator = this.schemaBuilder.buildArrayOf(`${name}Item`, schema, buildOptions);
        } else {
            validator = this.schemaBuilder.buildSchema(declared, name, buildOptions);
        }
        statements.push(`export const ${name} = ${validator};`);
        statements.push(`export type ${pascalCase(name)} = z.infer<typeof ${name}>;`);
        return statements;
    }
    private generateObjectValidator(name: string, properties: ReadonlyMap<string, string>): string {
        if (properties.size === 0) {
            return `export const ${name} = z.object({});`;
        }
        const props = [...properties]
            // Computed key, not a quoted one: in an object literal a
            // "__proto__" key — quoted or not — invokes the prototype setter and
            // creates no own property, so the field silently vanished from the
            // emitted shape at the client's runtime. Only [expr] is a plain key.
            .map(([key, schema]) => `  ${emitObjectKey(key)}: ${schema}`)
            .join(",\n");
        const statements = [
            `export const ${name} = z.object({`,
            props,
            "});",
            `export type ${pascalCase(name)} = z.infer<typeof ${name}>;`,
        ];
        return statements.join("\n");
    }
    private parameterSchema(parameter: Parameter): SwaggerDefinition {
        if (parameter.schema) {
            return parameter.schema;
        }
        // For OpenAPI 2.0, parameter properties are directly on the parameter
        return {
            type: parameter.type,
            format: parameter.format,
        } as SwaggerDefinition;
    }
    private resolveSchema(schema: SwaggerDefinition | { $ref: string }): SwaggerDefinition {
        if (isReferenceObject(schema)) {
            return this.components.resolve(schema.$ref)?.schema ?? {};
        }
        return schema as SwaggerDefinition;
    }
    private shouldCoerce(type: "path" | "query" | "header" | "body" | "response"): boolean {
        const typeMap = {
            path: "param",
            query: "query",
            header: "header",
            body: "body",
            response: "response",
        };
        const mappedType = typeMap[type] || type;
        if (typeof this.options.coerce === "boolean") {
            return this.options.coerce;
        }
        return this.options.coerce?.[mappedType as keyof typeof this.options.coerce] || false;
    }
    private isStrict(type: "path" | "query" | "header" | "body" | "response"): boolean {
        const typeMap = {
            path: "param",
            query: "query",
            header: "header",
            body: "body",
            response: "response",
        };
        const mappedType = typeMap[type] || type;
        if (typeof this.options.strict === "boolean") {
            return this.options.strict;
        }
        return this.options.strict?.[mappedType as keyof typeof this.options.strict] || false;
    }
}
