import { describe, expect, it } from "vitest";
import { StructureKind } from "ts-morph";
import { normalizeSchema, type SwaggerDefinition, type TypeGenOptions } from "@ng-openapi/shared";
import { escapeString, sanitizePropertyName, TypeResolver } from "../src/lib/generators/type/type-resolver";
import { EnumBuilder, toEnumKey } from "../src/lib/generators/type/enum-builder";
import { InterfaceBuilder } from "../src/lib/generators/type/interface-builder";
import { buildSdkTypes } from "../src/lib/generators/type/sdk-types";

const baseConfig: TypeGenOptions = {
    options: { dateType: "string", enumStyle: "enum" },
};

const resolver = () => new TypeResolver(baseConfig);

describe("escapeString / sanitizePropertyName", () => {
    it("escapes backslashes and single quotes", () => {
        expect(escapeString("it's a \\ test")).toBe("it\\'s a \\\\ test");
    });

    it("quotes property names that are not valid identifiers", () => {
        expect(sanitizePropertyName("valid_name$")).toBe("valid_name$");
        expect(sanitizePropertyName("kebab-case")).toBe('"kebab-case"');
        expect(sanitizePropertyName("123abc")).toBe('"123abc"');
    });
});

describe("TypeResolver", () => {
    it("maps primitives", () => {
        expect(resolver().resolve({ type: "string" })).toBe("string");
        expect(resolver().resolve({ type: "integer" })).toBe("number");
        expect(resolver().resolve({ type: "boolean" })).toBe("boolean");
    });

    it("maps date formats according to dateType", () => {
        expect(resolver().resolve({ type: "string", format: "date-time" })).toBe("string");
        const dateResolver = new TypeResolver({ options: { dateType: "Date" } });
        expect(dateResolver.resolve({ type: "string", format: "date-time" })).toBe("Date");
    });

    it("maps binary to Blob and appends null for nullable schemas", () => {
        expect(resolver().resolve({ type: "string", format: "binary" })).toBe("Blob");
        expect(resolver().resolve({ type: "string", nullable: true })).toBe("string | null");
    });

    it("keeps | null on nullable strings with a format (#118)", () => {
        expect(resolver().resolve({ type: "string", format: "uuid", nullable: true })).toBe("string | null");
        expect(resolver().resolve({ type: "string", format: "email", nullable: true })).toBe("string | null");
        expect(resolver().resolve({ type: "string", format: "uri", nullable: true })).toBe("string | null");
        expect(resolver().resolve({ type: "string", format: "binary", nullable: true })).toBe("Blob | null");
        expect(resolver().resolve({ type: "string", format: "uuid" })).toBe("string");
        // 3.1 type array folded by the normalizer — the exact repro from #118
        expect(
            resolver().resolve(
                normalizeSchema({ type: ["null", "string"], format: "uuid" } as unknown as SwaggerDefinition),
            ),
        ).toBe("string | null");
    });

    it("resolves $refs to pascal-cased names", () => {
        expect(resolver().resolve({ $ref: "#/components/schemas/user_profile" })).toBe("UserProfile");
    });

    it("renders inline enums as literal unions", () => {
        expect(resolver().resolve({ enum: ["a", "b"] } as SwaggerDefinition)).toBe("'a' | 'b'");
        expect(resolver().resolve({ enum: [1, 2] } as SwaggerDefinition)).toBe("1 | 2");
    });

    it("combines allOf/oneOf/anyOf", () => {
        const a: SwaggerDefinition = { $ref: "#/definitions/A" };
        const b: SwaggerDefinition = { $ref: "#/definitions/B" };
        expect(resolver().resolve({ allOf: [a, b] })).toBe("A & B");
        expect(resolver().resolve({ oneOf: [a, b] })).toBe("A | B");
        expect(resolver().resolve({ anyOf: [a, b] })).toBe("A | B");
    });

    it("deduplicates oneOf members", () => {
        const a: SwaggerDefinition = { type: "string" };
        const b: SwaggerDefinition = { type: "string" };
        expect(resolver().resolve({ oneOf: [a, b] })).toBe("string");
    });

    it("renders arrays and tuples", () => {
        expect(resolver().resolve({ type: "array", items: { type: "number" } })).toBe("Array<number>");
        expect(resolver().getArrayItemType([{ type: "string" }, { type: "number" }])).toBe("[string, number]");
    });

    it("renders inline objects with sanitized keys and requiredness", () => {
        const schema: SwaggerDefinition = {
            type: "object",
            required: ["id"],
            properties: {
                id: { type: "number" },
                "display-name": { type: "string" },
            },
        };
        expect(resolver().resolve(schema)).toBe('{ id: number; "display-name"?: string }');
    });

    it("renders additionalProperties as Record", () => {
        expect(resolver().resolve({ type: "object", additionalProperties: { type: "string" } })).toBe(
            "Record<string, string>",
        );
        expect(resolver().resolve({ type: "object" })).toBe("Record<string, unknown>");
    });

    it("handles JSON-Schema type arrays (3.1 style)", () => {
        expect(resolver().resolve({ type: ["string", "null"] as never })).toBe("string | null");
    });
});

describe("TypeResolver.withReferenceTracking", () => {
    it("records $refs resolved anywhere inside the tracked call, raw names untouched", () => {
        const r = resolver();
        const references = new Set<string>();
        r.withReferenceTracking(references, () =>
            r.resolve({
                type: "object",
                properties: {
                    owner: { $ref: "#/components/schemas/user_profile" },
                    tags: { type: "array", items: { $ref: "#/definitions/Tag" } },
                    variant: { oneOf: [{ $ref: "#/definitions/A" }, { type: "string" }] },
                },
            }),
        );
        expect([...references].sort()).toEqual(["A", "Tag", "user_profile"]);
    });

    it("does not record outside a tracked call and restores the previous sink", () => {
        const r = resolver();
        const outer = new Set<string>();
        const inner = new Set<string>();
        r.withReferenceTracking(outer, () => {
            r.withReferenceTracking(inner, () => r.resolve({ $ref: "#/definitions/Inner" }));
            r.resolve({ $ref: "#/definitions/Outer" });
        });
        r.resolve({ $ref: "#/definitions/Untracked" });
        expect([...inner]).toEqual(["Inner"]);
        expect([...outer]).toEqual(["Outer"]);
    });

    it("records a reference even when the schema resolution is cached", () => {
        const r = resolver();
        const schema: SwaggerDefinition = { $ref: "#/definitions/Cached" };
        r.resolve(schema); // primes the cache, untracked
        const references = new Set<string>();
        r.withReferenceTracking(references, () => r.resolve(schema));
        expect([...references]).toEqual(["Cached"]);
    });
});

describe("toEnumKey", () => {
    it("pascal-cases values and guards leading digits", () => {
        expect(toEnumKey("in progress")).toBe("InProgress");
        expect(toEnumKey(1)).toBe("_1");
        expect(toEnumKey(-2)).toBe("_n2");
    });

    it("sanitizes characters that are not identifier-safe", () => {
        // "+1"/"-1" as in GitHub-style reaction enums; "+1" as a raw object
        // key does not even parse in union style
        expect(toEnumKey("+1")).toBe("_1");
        expect(toEnumKey("-1")).toBe("_n1");
        expect(toEnumKey("a/b")).toBe("AB");
    });
});

describe("EnumBuilder", () => {
    const unionConfig: TypeGenOptions = { options: { dateType: "string", enumStyle: "union" } };

    it("returns no statements for empty enums", () => {
        expect(new EnumBuilder(baseConfig).build("Empty", { enum: [] } as SwaggerDefinition)).toEqual([]);
    });

    it("builds a TS enum in enum style", () => {
        const [statement] = new EnumBuilder(baseConfig).build("Status", {
            enum: ["active", "inactive"],
        } as SwaggerDefinition);
        expect(statement).toMatchObject({
            kind: StructureKind.Enum,
            name: "Status",
            members: [
                { name: "Active", value: "active" },
                { name: "Inactive", value: "inactive" },
            ],
        });
    });

    it("builds a union type + const in union style", () => {
        const [alias, constant] = new EnumBuilder(unionConfig).build("Status", {
            enum: ["active"],
        } as SwaggerDefinition);
        expect(alias).toMatchObject({ kind: StructureKind.TypeAlias, name: "Status", type: "'active'" });
        expect(constant).toMatchObject({ kind: StructureKind.VariableStatement });
    });

    it("skips null enum values instead of throwing (OpenAPI 3.1)", () => {
        const [statement] = new EnumBuilder(baseConfig).build("Direction", {
            enum: ["In", "Out", null],
        } as unknown as SwaggerDefinition);
        expect(statement).toMatchObject({
            kind: StructureKind.Enum,
            members: [
                { name: "In", value: "In" },
                { name: "Out", value: "Out" },
            ],
        });
    });

    it("keeps null in the union type in union style", () => {
        const [alias] = new EnumBuilder(unionConfig).build("Direction", {
            enum: ["In", null],
        } as unknown as SwaggerDefinition);
        expect(alias).toMatchObject({ kind: StructureKind.TypeAlias, type: "'In' | null" });
    });

    it("casts union members to NonNullable when the type admits null", () => {
        const [, constant] = new EnumBuilder(unionConfig).build("Direction", {
            enum: ["In", null],
        } as unknown as SwaggerDefinition);
        expect(JSON.stringify(constant)).toContain("'In' as NonNullable<Direction>");
    });

    it.each([
        ["enum", baseConfig],
        ["union", unionConfig],
    ])("emits the type null for an enum of only null in %s style", (_style, config) => {
        expect(new EnumBuilder(config).build("Nil", { enum: [null] } as unknown as SwaggerDefinition)).toEqual([
            { kind: StructureKind.TypeAlias, name: "Nil", type: "null", isExported: true },
        ]);
    });

    it("keeps mixed string/number enums all-strings in enum style", () => {
        const [statement] = new EnumBuilder(baseConfig).build("Mixed", {
            enum: ["a", 1],
        } as SwaggerDefinition);
        expect(statement).toMatchObject({
            members: [
                { name: "A", value: "a" },
                { name: "_1", value: "1" },
            ],
        });
    });

    // enumMemberNames is what the normalizer resolved from enumNameExtensions /
    // generateEnumBasedOnDescription; the builder only consumes it
    describe("with normalizer-resolved member names", () => {
        it("names numeric enum members in enum style", () => {
            const [statement] = new EnumBuilder(baseConfig).build("Kind", {
                enum: [0, 1],
                enumMemberNames: ["Unknown", "Full"],
            } as SwaggerDefinition);
            expect(statement).toMatchObject({
                members: [
                    { name: "Unknown", value: 0 },
                    { name: "Full", value: 1 },
                ],
            });
        });

        it("names the const object keys in union style and leaves the union itself alone", () => {
            const [alias, constant] = new EnumBuilder(unionConfig).build("Kind", {
                enum: [0, "b"],
                enumMemberNames: ["Unknown", "Beta"],
            } as SwaggerDefinition);
            expect(alias).toMatchObject({ type: "0 | 'b'" });
            expect(constant).toMatchObject({
                declarations: [{ name: "Kind", initializer: "{ Unknown: 0 as Kind,\nBeta: 'b' as Kind }" }],
            });
        });

        it("drops the JSON description from the docs only under generateEnumBasedOnDescription", () => {
            const definition = {
                enum: [1],
                enumMemberNames: ["First"],
                description: "Plain prose",
            } as SwaggerDefinition;
            const [withDocs] = new EnumBuilder(baseConfig).build("Kind", definition);
            expect(withDocs).toMatchObject({ docs: ["Plain prose"] });

            const [withoutDocs] = new EnumBuilder({
                options: { ...baseConfig.options, generateEnumBasedOnDescription: true },
            }).build("Kind", definition);
            expect(withoutDocs).toMatchObject({ docs: undefined });
        });
    });
});

describe("InterfaceBuilder", () => {
    const builder = () => new InterfaceBuilder(resolver());

    it("builds properties with requiredness, readonly and docs", () => {
        const properties = builder().buildProperties({
            required: ["id"],
            properties: {
                id: { type: "number", readOnly: true },
                name: { type: "string", description: "Display name" },
            },
        });
        expect(properties).toEqual([
            { name: "id", type: "number", isReadonly: true, hasQuestionToken: false, docs: undefined },
            { name: "name", type: "string", isReadonly: undefined, hasQuestionToken: true, docs: ["Display name"] },
        ]);
    });

    it("emits index signatures for property-less definitions", () => {
        expect(builder().buildIndexSignatures({ additionalProperties: false })[0].returnType).toBe("never");
        expect(builder().buildIndexSignatures({ additionalProperties: true })[0].returnType).toBe("any");
        expect(builder().buildIndexSignatures({})[0].returnType).toBe("unknown");
        expect(builder().buildIndexSignatures({ properties: { a: { type: "string" } } })).toEqual([]);
    });
});

describe("buildSdkTypes", () => {
    it("emits RequestOptions without parse by default", () => {
        const [statement] = buildSdkTypes(baseConfig);
        expect(statement).toMatchObject({ kind: StructureKind.Interface, name: "RequestOptions" });
        const names = (statement as { properties: { name: string }[] }).properties.map((p) => p.name);
        expect(names).not.toContain("parse");
    });

    it("adds parse + TReturnType when response validation is on", () => {
        const config: TypeGenOptions = {
            options: { dateType: "string", enumStyle: "enum", validation: { response: true } },
        };
        const [statement] = buildSdkTypes(config);
        const typed = statement as { properties: { name: string }[]; typeParameters: string[] };
        expect(typed.properties.map((p) => p.name)).toContain("parse");
        expect(typed.typeParameters).toContain("TReturnType");
    });
});
