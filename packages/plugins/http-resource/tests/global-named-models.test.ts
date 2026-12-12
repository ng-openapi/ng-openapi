import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createOutputDirs, expectGeneratedCodeCompiles, expectModelReferencesBound } from "@ng-openapi/testing";
import type { GeneratorConfig } from "ng-openapi";
import { generateFromConfig } from "ng-openapi";
import { HttpResourcePlugin } from "../src";

/**
 * Models named like a TypeScript global in resources (#147). A resource file
 * gets its model imports the way a service does, so it had the same gap: a
 * `Document` the language service could resolve as the DOM's was never
 * imported, and the resource was typed with the global.
 */

const outputDirs = createOutputDirs();
afterAll(outputDirs.cleanup);

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const ok = (schema: unknown) => ({
    "200": { description: "OK", content: { "application/json": { schema } } },
});
const idParameter = { name: "id", in: "path", required: true, schema: { type: "string" } };
const info = { title: "Models named like globals", version: "1.0.0" };

const GLOBAL_NAMED_SPEC = {
    openapi: "3.0.3",
    info,
    paths: {
        "/documents/{id}": {
            get: {
                tags: ["Documents"],
                operationId: "getDocument",
                parameters: [idParameter],
                responses: ok(ref("Document")),
            },
        },
        "/events": {
            get: {
                tags: ["Events"],
                operationId: "listEvents",
                parameters: [{ name: "location", in: "query", schema: ref("Location") }],
                responses: ok({ type: "array", items: ref("Event") }),
            },
        },
    },
    components: {
        schemas: {
            Document: { type: "object", properties: { id: { type: "string" }, title: { type: "string" } } },
            Event: { type: "object", properties: { name: { type: "string" }, location: ref("Location") } },
            Location: { type: "string", enum: ["onsite", "remote"] },
        },
    },
};

async function generate(prefix: string, spec: unknown, options: Partial<GeneratorConfig["options"]> = {}) {
    const output = outputDirs.create(prefix);
    const input = join(output, "spec.json");
    writeFileSync(input, JSON.stringify(spec));
    const { warnings } = await generateFromConfig({
        input,
        output,
        options: { dateType: "string", enumStyle: "enum", generateServices: true, ...options },
        plugins: [HttpResourcePlugin],
    });
    return { output, warnings, read: (...segments: string[]) => readFileSync(join(output, ...segments), "utf8") };
}

/** The names a generated file imports from `moduleSpecifier`. */
function importedFrom(source: string, moduleSpecifier: string): string[] {
    return source
        .split("\n")
        .filter((line) => line.startsWith("import ") && line.endsWith(` from "${moduleSpecifier}";`))
        .flatMap((line) => line.slice(line.indexOf("{") + 1, line.indexOf("}")).split(","))
        .map((name) => name.trim());
}

describe("models named like a TypeScript global, in resources (#147)", () => {
    it("imports them into the resources that reference them", async () => {
        const { output, warnings, read } = await generate("hr-global-names-", GLOBAL_NAMED_SPEC);

        expect(importedFrom(read("resources", "documents.resource.ts"), "../models")).toEqual(["Document"]);
        expect(importedFrom(read("resources", "events.resource.ts"), "../models")).toEqual(
            expect.arrayContaining(["Event", "Location"]),
        );

        expectModelReferencesBound(output);
        expectGeneratedCodeCompiles(output, "httpResource output");
        expect(warnings).toEqual([]);
    });

    it("imports them from the barrel when every model has a file of its own", async () => {
        const { output, read } = await generate("hr-global-names-per-type-", GLOBAL_NAMED_SPEC, {
            modelFileStructure: "per-type",
        });

        expect(importedFrom(read("resources", "documents.resource.ts"), "../models")).toEqual(["Document"]);

        expectModelReferencesBound(output);
        expectGeneratedCodeCompiles(output, "httpResource output");
    });

    it("goes by the name a model is emitted under, not by the schema's", async () => {
        // Neither schema is named like a global; `naming.models` makes them so.
        const spec = {
            openapi: "3.0.3",
            info,
            paths: {
                "/custom": { get: { tags: ["Things"], operationId: "getCustom", responses: ok(ref("Custom")) } },
                "/message": { get: { tags: ["Things"], operationId: "getMessage", responses: ok(ref("Message")) } },
            },
            components: {
                schemas: {
                    Custom: { type: "object", properties: { id: { type: "string" } } },
                    Message: { type: "object", properties: { text: { type: "string" } } },
                },
            },
        };
        const { output, read } = await generate("hr-global-names-decorated-", spec, {
            naming: { models: { suffix: "Event" } },
        });

        expect(importedFrom(read("resources", "things.resource.ts"), "../models")).toEqual(
            expect.arrayContaining(["CustomEvent", "MessageEvent"]),
        );

        expectModelReferencesBound(output);
        expectGeneratedCodeCompiles(output, "httpResource output");
    });

    it("imports a model named `Date` where dates are typed as strings", async () => {
        // No resource of such a client names the built-in, so the name is the model's.
        const spec = {
            openapi: "3.0.3",
            info,
            paths: {
                "/dates/{id}": {
                    get: {
                        tags: ["Dates"],
                        operationId: "getDate",
                        parameters: [idParameter],
                        responses: ok(ref("Date")),
                    },
                },
            },
            components: {
                schemas: { Date: { type: "object", properties: { iso: { type: "string" } } } },
            },
        };
        const { output, warnings, read } = await generate("hr-date-names-", spec, { generateServices: false });

        expect(importedFrom(read("resources", "dates.resource.ts"), "../models")).toEqual(["Date"]);
        expect(warnings).toEqual([]);

        expectModelReferencesBound(output);
        expectGeneratedCodeCompiles(output, "httpResource output");
    });

    it("imports a model named like an export of rxjs or Angular from the models", async () => {
        // Unresolved, so the language service imports it — from the module it
        // ranks first among those exporting the name, which is not the models.
        const spec = {
            openapi: "3.0.3",
            info,
            paths: {
                "/subscriptions/{id}": {
                    get: {
                        tags: ["Billing"],
                        operationId: "getSubscription",
                        parameters: [idParameter],
                        responses: ok(ref("Subscription")),
                    },
                },
                "/versions/{id}": {
                    get: {
                        tags: ["Billing"],
                        operationId: "getVersion",
                        parameters: [idParameter],
                        responses: ok(ref("Version")),
                    },
                },
            },
            components: {
                schemas: {
                    Subscription: { type: "object", properties: { plan: { type: "string" } } },
                    Version: { type: "object", properties: { label: { type: "string" } } },
                },
            },
        };
        const { output, warnings, read } = await generate("hr-package-names-", spec);

        const billing = read("resources", "billing.resource.ts");
        expect(importedFrom(billing, "../models")).toEqual(expect.arrayContaining(["Subscription", "Version"]));
        // A resource needs nothing from rxjs, so the guessed import goes altogether.
        expect(billing).not.toContain('from "rxjs"');
        expect(importedFrom(billing, "@angular/core")).not.toContain("Version");

        expectModelReferencesBound(output);
        expectGeneratedCodeCompiles(output, "httpResource output");
        expect(warnings).toEqual([]);
    });

    it("keeps a name the resource imports for itself, and warns", async () => {
        const spec = {
            openapi: "3.0.3",
            info,
            paths: {
                "/params": { get: { tags: ["Params"], operationId: "getParams", responses: ok(ref("HttpParams")) } },
            },
            components: {
                schemas: { HttpParams: { type: "object", properties: { page: { type: "integer" } } } },
            },
        };
        const { output, warnings, read } = await generate("hr-import-names-", spec, { generateServices: false });

        const params = read("resources", "params.resource.ts");
        expect(importedFrom(params, "@angular/common/http")).toContain("HttpParams");
        expect(importedFrom(params, "../models")).not.toContain("HttpParams");

        const aboutHttpParams = warnings.filter((warning) => warning.includes('"HttpParams"'));
        expect(aboutHttpParams).toHaveLength(1);
        expect(aboutHttpParams[0]).toContain("@angular/common/http");

        expectModelReferencesBound(output, { except: ["HttpParams"] });
        expectGeneratedCodeCompiles(output, "httpResource output");
    });
});
