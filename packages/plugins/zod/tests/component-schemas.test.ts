import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { expectGeneratedCodeCompiles } from "@ng-openapi/testing";
import { generateFromConfig } from "ng-openapi";
import type { z } from "zod";
import type { PluginGeneratorContext } from "@ng-openapi/shared";
import { ZodPlugin } from "../src";
import type { ZodPluginOptions } from "../src/lib/utils/types";

// Must live outside node_modules: the generator resolves auto-imports through
// the TypeScript language service, which ignores files under node_modules.
const tmpRoot = join(process.cwd(), "tmp", "ng-openapi-tests");
mkdirSync(tmpRoot, { recursive: true });
const tempDirs: string[] = [];

afterAll(() => {
    for (const dir of tempDirs) {
        try {
            rmSync(dir, { recursive: true, force: true });
        } catch {
            // best-effort cleanup
        }
    }
});

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: unknown) => ({ content: { "application/json": { schema } } });

/** One POST per schema, which takes and returns it. */
const echo = (...names: string[]) =>
    Object.fromEntries(
        names.map((name) => [
            `/${name}`,
            {
                post: {
                    tags: ["Echo"],
                    operationId: `echo-${name}`,
                    requestBody: json(ref(name)),
                    responses: { "200": { description: "OK", ...json(ref(name)) } },
                },
            },
        ]),
    );

async function generate(schemas: Record<string, unknown>, paths: object, options?: ZodPluginOptions) {
    const output = mkdtempSync(join(tmpRoot, "zod-components-"));
    tempDirs.push(output);
    const input = join(output, "spec.json");
    writeFileSync(
        input,
        JSON.stringify({ openapi: "3.0.3", info: { title: "t", version: "1.0.0" }, components: { schemas }, paths }),
    );

    // The config takes a class, so options are bound by a subclass.
    class ConfiguredPlugin extends ZodPlugin {
        constructor(context: PluginGeneratorContext) {
            super(context, options);
        }
    }

    const { warnings } = await generateFromConfig({
        input,
        output,
        options: { dateType: "string", enumStyle: "union", generateServices: false },
        plugins: [ConfiguredPlugin],
    });

    const read = (file: string) => readFileSync(join(output, "validators", file), "utf8");
    // Loaded for real: a const read before it is initialized type-checks.
    const load = async (): Promise<Record<string, z.ZodType>> =>
        import(/* @vite-ignore */ pathToFileURL(join(output, "validators", "index.ts")).href);
    return { output, read, load, warnings };
}

/** Kept apart: its model, `type Labels = Record<string, Labels>`, does not compile. Its validator does. */
const RECURSIVE_RECORD = { Labels: { type: "object", additionalProperties: ref("Labels") } };

const RECURSIVE = {
    TreeNode: {
        type: "object",
        description: "A node",
        properties: { name: { type: "string" }, children: { type: "array", items: ref("TreeNode") } },
    },
    Author: {
        type: "object",
        required: ["name"],
        properties: { name: { type: "string" }, books: { type: "array", items: ref("Book") } },
    },
    Book: {
        type: "object",
        required: ["author"],
        properties: { title: { type: "string" }, author: ref("Author"), meta: { type: "object", properties: { sequel: ref("Book") } } },
    },
    Filter: {
        type: "object",
        oneOf: [
            { type: "object", required: ["and"], properties: { and: { type: "array", items: ref("Filter") } } },
            { type: "object", required: ["field"], properties: { field: { type: "string" } } },
        ],
    },
    Nested: { type: "array", items: ref("Nested") },
    Base: { type: "object", required: ["id"], properties: { id: { type: "string" }, parts: { type: "array", items: ref("Part") } } },
    Part: { type: "object", allOf: [ref("Base"), { type: "object", required: ["size"], properties: { size: { type: "number" } } }] },
    Linked: { type: "object", nullable: true, required: ["next"], properties: { next: ref("Linked") } },
};

const CASES: [name: string, valid: unknown, invalid: unknown][] = [
    ["TreeNode", { name: "a", children: [{ children: [{ name: "b" }] }] }, { children: [{ children: [{ name: 1 }] }] }],
    ["Author", { name: "a", books: [{ author: { name: "b" } }] }, { name: "a", books: [{ author: { name: 1 } }] }],
    [
        "Book",
        { author: { name: "a" }, meta: { sequel: { author: { name: "b" } } } },
        { author: { name: "a" }, meta: { sequel: {} } },
    ],
    ["Filter", { and: [{ and: [{ field: "x" }] }] }, { and: [{ and: [{ field: 1 }] }] }],
    ["Labels", { a: { b: {} } }, { a: { b: 1 } }],
    ["Nested", [[], [[]]], [[1]]],
    ["Part", { id: "1", size: 1, parts: [{ id: "2", size: 2 }] }, { id: "1", size: 1, parts: [{ id: "2" }] }],
    ["Base", { id: "1", parts: [{ id: "2", size: 2 }] }, { id: "1", parts: [{ id: "2" }] }],
    ["Linked", { next: { next: null } }, { next: { next: 1 } }],
];

describe("recursive schemas (#149)", () => {
    it.each([
        ["default options", undefined],
        // `z.object(...).strict()` reads a recursive getter too early
        ["strict and coerce", { strict: true, coerce: { param: true } }],
    ])("validate at every depth: %s", async (_, options) => {
        const schemas = { ...RECURSIVE, ...RECURSIVE_RECORD };
        const { load, warnings } = await generate(schemas, echo(...Object.keys(schemas)), options);

        const validators = await load();
        for (const [name, valid, invalid] of CASES) {
            for (const suffix of ["Body", "200Response"]) {
                const validator = validators[`echo${name}${suffix}`];
                expect(validator, `${name}${suffix}`).toBeDefined();
                expect(validator.safeParse(valid).success, `${name}${suffix} accepts`).toBe(true);
                expect(validator.safeParse(invalid).success, `${name}${suffix} rejects`).toBe(false);
            }
        }
        expect(warnings).toEqual([]);
    });

    it.each([
        ["default options", undefined],
        ["strict and coerce", { strict: true, coerce: true }],
    ])("compile: %s", async (_, options) => {
        const { output } = await generate(RECURSIVE, echo(...Object.keys(RECURSIVE)), options);

        expectGeneratedCodeCompiles(output, "zod output");
    });

    it("rejects unknown keys below the recursion point when strict", async () => {
        const { load } = await generate(RECURSIVE, echo("TreeNode"), { strict: true });

        const { echoTreeNodeBody } = await load();
        expect(echoTreeNodeBody.safeParse({ children: [{ children: [] }] }).success).toBe(true);
        expect(echoTreeNodeBody.safeParse({ children: [{ extra: 1 }] }).success).toBe(false);
    });

    it("keeps the inferred type of a recursive object", async () => {
        const { output, read } = await generate(RECURSIVE, echo("TreeNode", "Author", "Book", "Filter", "Part"));

        expect(read("schemas.ts")).not.toContain("z.ZodType<any>");
        writeFileSync(
            join(output, "probe.ts"),
            `import { EchoTreeNodeBody, EchoAuthorBody, EchoPartBody } from "./validators";
type IsAny<T> = 0 extends 1 & T ? true : false;
export const tree: IsAny<NonNullable<EchoTreeNodeBody["children"]>[number]["name"]> = false;
export const author: IsAny<NonNullable<EchoAuthorBody["books"]>[number]["author"]["name"]> = false;
export const part: IsAny<NonNullable<EchoPartBody["parts"]>[number]["size"]> = false;
`,
        );
        expectGeneratedCodeCompiles(output, "zod output");
    });
});

describe("schemas composed of each other", () => {
    const pet = (kind: string) => ({
        type: "object",
        allOf: [ref("Animal"), { type: "object", required: [kind], properties: { [kind]: { type: "string" } } }],
    });
    const PETS = { Animal: { type: "object", oneOf: [ref("Cat"), ref("Dog")] }, Cat: pet("meow"), Dog: pet("bark") };

    it.each([[["Animal", "Cat", "Dog"]], [["Dog", "Cat", "Animal"]]])(
        "validate a base and its subtypes, generated in the order %s",
        async (order) => {
            const { load, warnings } = await generate(PETS, echo(...order));

            const { echoAnimalBody, echoCatBody } = await load();
            expect(echoAnimalBody.safeParse({ meow: "x" }).success).toBe(true);
            expect(echoAnimalBody.safeParse({ bark: "x" }).success).toBe(true);
            expect(echoAnimalBody.safeParse({ meow: 1 }).success).toBe(false);
            expect(echoCatBody.safeParse({ meow: "x" }).success).toBe(true);
            expect(echoCatBody.safeParse({ bark: "x" }).success).toBe(false);
            const zodWarnings = warnings.filter((warning) => warning.startsWith("Zod:"));
            expect(zodWarnings).toHaveLength(2);
            expect(zodWarnings.join()).toMatch(/"Animal"/);
        },
    );

    it("does not overflow when the cycle is first entered through a property", async () => {
        const schemas = {
            // B is complete by the time the second member refers to it
            A: { type: "object", allOf: [{ type: "object", properties: { b: ref("B") } }, ref("B")] },
            B: { type: "object", allOf: [ref("A"), { type: "object", properties: { n: { type: "number" } } }] },
        };
        const { load } = await generate(schemas, echo("A", "B"));

        const { echoABody, echoBBody } = await load();
        for (const validator of [echoABody, echoBBody]) {
            expect(validator.safeParse({ n: 1, b: { n: 2 } }).success).toBe(true);
        }
        expect(echoBBody.safeParse({ n: "x" }).success).toBe(false);
    });

    it("does not overflow on unions of each other", async () => {
        const schemas = {
            Left: { type: "object", oneOf: [ref("Right"), { type: "string" }] },
            Right: { type: "object", anyOf: [{ type: "object", oneOf: [ref("Left")] }, { type: "number" }] },
        };
        const { load, warnings } = await generate(schemas, echo("Left", "Right"));

        const { echoLeftBody, echoRightBody } = await load();
        expect(echoLeftBody.safeParse(true).success).toBe(true);
        expect(echoRightBody.safeParse(true).success).toBe(true);
        expect(warnings.filter((warning) => warning.startsWith("Zod:"))).toHaveLength(2);
    });
});

describe("array components", () => {
    it.each(["List", "Alias"])("keep nullable, description and read-only stripping: %s", async (name) => {
        const schemas = {
            Item: {
                type: "object",
                required: ["id"],
                properties: { id: { type: "string", readOnly: true }, n: { type: "string" } },
            },
            List: { type: "array", nullable: true, description: "Items", minItems: 1, items: ref("Item") },
            Alias: ref("List"),
        };
        const { load } = await generate(schemas, echo(name));

        const validators = await load();
        const body = validators[`echo${name}Body`];
        const response = validators[`echo${name}200Response`];
        expect(body.safeParse([{ n: "x" }]).success).toBe(true);
        expect(response.safeParse([{ n: "x" }]).success).toBe(false);
        for (const validator of [body, response]) {
            expect(validator.safeParse(null).success).toBe(true);
            expect(validator.safeParse([]).success).toBe(false);
            expect(validator.description).toBe("Items");
        }
    });
});

describe("shared schemas", () => {
    it("emits a schema once however often it is referenced", async () => {
        // Inlined, each level doubles the output: 40 of them never finished.
        const levels = 40;
        const schemas = Object.fromEntries(
            Array.from({ length: levels }, (_, i) => [
                `Level${i}`,
                {
                    type: "object",
                    properties:
                        i + 1 < levels
                            ? { left: ref(`Level${i + 1}`), right: ref(`Level${i + 1}`) }
                            : { leaf: { type: "string" } },
                },
            ]),
        );
        const { read, load } = await generate(schemas, echo("Level0"));

        expect(read("schemas.ts").match(/^export const /gm)).toHaveLength(levels);
        expect((await load())["echoLevel0Body"].safeParse({ left: { right: { left: 1 } } }).success).toBe(false);
    });

    it("strips read-only properties from bodies only, through a reference", async () => {
        const schemas = {
            Order: { type: "object", properties: { customer: ref("Customer"), status: ref("Status") } },
            Customer: { type: "object", required: ["id"], properties: { id: { type: "string", readOnly: true } } },
            Status: { type: "string", enum: ["open"] },
        };
        const { read, load } = await generate(schemas, echo("Order"));

        const { echoOrderBody, echoOrder200Response } = await load();
        expect(echoOrderBody.safeParse({ customer: {} }).success).toBe(true);
        expect(echoOrder200Response.safeParse({ customer: {} }).success).toBe(false);
        // Nothing to strip in Status, so both use the one const
        expect(read("schemas.ts").match(/const \w+/g)?.sort()).toEqual([
            "const customerSchema",
            "const customerWritableSchema",
            "const orderSchema",
            "const orderWritableSchema",
            "const statusSchema",
        ]);
    });

    it("applies nullable, default and description of the target where it is referenced", async () => {
        const schemas = {
            Holder: { type: "object", required: ["note"], properties: { note: ref("Note"), size: ref("Size") } },
            Note: { type: "string", nullable: true, description: "A note" },
            Size: { type: "string", enum: ["s", "m"], default: "m" },
        };
        const { load } = await generate(schemas, echo("Holder"));

        const holder = (await load())["echoHolderBody"] as z.ZodObject<Record<string, z.ZodType>>;
        expect(holder.parse({ note: null })).toEqual({ note: null, size: "m" });
        expect(holder.safeParse({}).success).toBe(false);
        expect(holder.shape["note"].description).toBe("A note");
    });

    it("keeps component names apart that share a camelCase form", async () => {
        const schemas = {
            Level_1: { type: "object", required: ["a"], properties: { a: { type: "string" } } },
            Level1: { type: "object", required: ["b"], properties: { b: { type: "string" } } },
        };
        const { load } = await generate(schemas, {
            "/a": { get: { tags: ["A"], operationId: "a", responses: { "200": { description: "", ...json(ref("Level_1")) } } } },
            "/b": { get: { tags: ["B"], operationId: "b", responses: { "200": { description: "", ...json(ref("Level1")) } } } },
        });

        const { a200Response, b200Response } = await load();
        expect(a200Response.safeParse({ a: "x" }).success).toBe(true);
        expect(b200Response.safeParse({ b: "x" }).success).toBe(true);
        expect(b200Response.safeParse({ a: "x" }).success).toBe(false);
    });

    it("warns about a reference that leads nowhere and accepts any value there", async () => {
        const schemas = {
            Holder: { type: "object", properties: { gone: ref("Missing"), loop: ref("Ping") } },
            Ping: ref("Pong"),
            Pong: ref("Ping"),
        };
        const { load, warnings } = await generate(schemas, echo("Holder"));

        expect((await load())["echoHolderBody"].safeParse({ gone: 1, loop: "x" }).success).toBe(true);
        const zodWarnings = warnings.filter((warning) => warning.startsWith("Zod:"));
        expect(zodWarnings).toHaveLength(2);
        expect(zodWarnings.join()).toMatch(/Missing.*Ping/s);
    });
});
