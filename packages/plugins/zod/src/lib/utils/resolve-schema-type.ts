import { SwaggerDefinition } from "@ng-openapi/shared";

/** The type a schema is built as: a type list counts as its first type that is not null. */
export function resolveSchemaType(schema: SwaggerDefinition): string {
    if (Array.isArray(schema.type)) {
        const nonNullType = schema.type.find((t) => t !== "null");
        return nonNullType || "any";
    }
    return schema.type || "any";
}
