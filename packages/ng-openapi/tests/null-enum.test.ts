import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createOutputDirs, expectGeneratedCodeCompiles } from "@ng-openapi/testing";
import { generateFromConfig } from "ng-openapi";

/**
 * Regression coverage for #148: an `enum` list holding `null` (valid in
 * OpenAPI 3.1) aborted generation with "Cannot read properties of null".
 * `Direction` mixes strings with `null`; `Nothing` holds only `null`, which
 * has no members and must still be a type the models and services can name.
 */

const outputDirs = createOutputDirs();
afterAll(outputDirs.cleanup);

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

const NULL_ENUM_SPEC = {
    openapi: "3.1.0",
    info: { title: "repro", version: "1.0.0" },
    paths: {
        "/items": {
            get: {
                operationId: "getItems",
                responses: {
                    "200": { description: "OK", content: { "application/json": { schema: ref("Item") } } },
                },
            },
        },
    },
    components: {
        schemas: {
            Direction: { enum: ["In", "Out", null] },
            Nothing: { enum: [null] },
            Item: {
                type: "object",
                properties: {
                    direction: { oneOf: [{ type: "null" }, ref("Direction")] },
                    nothing: ref("Nothing"),
                },
            },
        },
    },
};

async function generate(options: { enumStyle: "enum" | "union"; modelFileStructure: "single" | "per-type" }) {
    const output = outputDirs.create("null-enum-");
    writeFileSync(join(output, "spec.json"), JSON.stringify(NULL_ENUM_SPEC));
    await generateFromConfig({
        input: join(output, "spec.json"),
        output,
        options: { dateType: "string", generateServices: true, ...options },
    });
    return output;
}

describe("enum values that include null (#148)", () => {
    for (const enumStyle of ["enum", "union"] as const) {
        for (const modelFileStructure of ["single", "per-type"] as const) {
            it(`generates compiling code: ${enumStyle} style, ${modelFileStructure} model files`, async () => {
                const output = await generate({ enumStyle, modelFileStructure });
                const models =
                    modelFileStructure === "single"
                        ? readFileSync(join(output, "models", "index.ts"), "utf8")
                        : readFileSync(join(output, "models", "nothing.ts"), "utf8");

                expect(models).toContain("export type Nothing = null;");
                if (modelFileStructure === "single" && enumStyle === "union") {
                    expect(models).toContain("export type Direction = 'In' | 'Out' | null;");
                    expect(models).toContain("'In' as NonNullable<Direction>");
                }

                // The members of a union that admits null still read as their literals.
                if (enumStyle === "union") {
                    writeFileSync(
                        join(output, "usage.ts"),
                        'import { Direction } from "./models";\nexport const label: string = Direction.In;\n',
                    );
                }

                expectGeneratedCodeCompiles(output);
            });
        }
    }
});
