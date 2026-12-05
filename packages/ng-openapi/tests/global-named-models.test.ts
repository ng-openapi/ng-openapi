import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
    bareBuiltInTypeReferences,
    createOutputDirs,
    expectGeneratedCodeCompiles,
    expectModelReferencesBound,
    fixturePath,
} from "@ng-openapi/testing";
import type { GeneratorConfig } from "ng-openapi";
import { generateFromConfig } from "ng-openapi";
import { HttpResourcePlugin } from "@ng-openapi/http-resource";
import { EMITTED_BUILT_IN_TYPES } from "@ng-openapi/shared";

/**
 * Regression coverage for #147: a schema named `Document` was declared in the
 * models and never imported into the services, so every signature that named
 * it was typed with the DOM's `Document` instead. The same held for any name
 * TypeScript already knows as a global — `Event`, `Location`, `Error` — because
 * the model imports came from a language-service fix that only imports names
 * it cannot resolve.
 *
 * The output compiled all along, which is why these tests ask the checker
 * where each name is declared (`expectModelReferencesBound`) rather than
 * whether the files type-check.
 */

const outputDirs = createOutputDirs();
afterAll(outputDirs.cleanup);

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const ok = (schema: unknown) => ({
    "200": { description: "OK", content: { "application/json": { schema } } },
});
const jsonBody = (schema: unknown) => ({ required: true, content: { "application/json": { schema } } });
const idParameter = { name: "id", in: "path", required: true, schema: { type: "string" } };
const info = { title: "Models named like globals", version: "1.0.0" };

/** Interfaces and an enum, as a response, a request body, array items and a parameter. */
const GLOBAL_NAMED_SPEC = {
    openapi: "3.0.3",
    info,
    paths: {
        "/documents/{id}": {
            get: {
                tags: ["Documents"],
                operationId: "getDocument",
                // Becomes a JSDoc on the first request-parameter interface, the
                // statement an import has to be inserted in front of.
                description: "Reads one document.",
                parameters: [idParameter],
                responses: ok(ref("Document")),
            },
            put: {
                tags: ["Documents"],
                operationId: "updateDocument",
                parameters: [idParameter],
                requestBody: jsonBody(ref("Document")),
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
            post: {
                tags: ["Events"],
                operationId: "createEvent",
                requestBody: jsonBody(ref("Event")),
                responses: ok(ref("Error")),
            },
        },
    },
    components: {
        schemas: {
            Document: { type: "object", properties: { id: { type: "string" }, title: { type: "string" } } },
            Event: { type: "object", properties: { name: { type: "string" }, location: ref("Location") } },
            Location: { type: "string", enum: ["onsite", "remote"] },
            Error: { type: "object", properties: { code: { type: "integer" }, message: { type: "string" } } },
        },
    },
};

function writeSpec(dir: string, spec: unknown): string {
    const input = join(dir, "spec.json");
    writeFileSync(input, JSON.stringify(spec));
    return input;
}

async function generate(prefix: string, spec: unknown, options: Partial<GeneratorConfig["options"]> = {}) {
    const output = outputDirs.create(prefix);
    const { warnings } = await generateFromConfig({
        input: writeSpec(output, spec),
        output,
        options: { dateType: "string", enumStyle: "enum", generateServices: true, ...options },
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

describe("models named like a TypeScript global (#147)", () => {
    it("imports them into the services that reference them", async () => {
        const { output, warnings, read } = await generate("global-names-", GLOBAL_NAMED_SPEC);

        expect(importedFrom(read("services", "documents.service.ts"), "../models")).toContain("Document");
        expect(importedFrom(read("services", "events.service.ts"), "../models")).toEqual(
            expect.arrayContaining(["Event", "Location", "Error"]),
        );
        // A service that names none of them imports none of them.
        expect(importedFrom(read("services", "documents.service.ts"), "../models")).not.toContain("Event");

        expectModelReferencesBound(output);
        expectGeneratedCodeCompiles(output);
        expect(warnings).toEqual([]);
    });

    it("imports them into the request-parameter interfaces", async () => {
        const { output, read } = await generate("global-names-params-", GLOBAL_NAMED_SPEC, {
            useSingleRequestParameter: true,
        });

        // The interfaces live next to the models, so the barrel is `.`.
        expect(importedFrom(read("models", "request-params.ts"), ".")).toEqual(
            expect.arrayContaining(["Document", "Location", "Event"]),
        );
        // The parameters moved into the interfaces; the responses stayed.
        expect(importedFrom(read("services", "events.service.ts"), "../models")).toEqual(
            expect.arrayContaining(["Event", "Error", "ListEventsParams"]),
        );

        expectModelReferencesBound(output);
        expectGeneratedCodeCompiles(output);
    });

    it("imports them from the barrel when every model has a file of its own", async () => {
        const { output, read } = await generate("global-names-per-type-", GLOBAL_NAMED_SPEC, {
            modelFileStructure: "per-type",
            useSingleRequestParameter: true,
        });

        expect(importedFrom(read("services", "documents.service.ts"), "../models")).toContain("Document");

        expectModelReferencesBound(output);
        expectGeneratedCodeCompiles(output);
    });

    it("imports a request-parameter interface that is named like one", async () => {
        // `HkdfParams` is a WebCrypto dictionary in the DOM's types.
        const spec = {
            openapi: "3.0.3",
            info,
            paths: {
                "/keys/{id}/hkdf": {
                    post: {
                        tags: ["Keys"],
                        operationId: "hkdf",
                        parameters: [idParameter],
                        responses: ok({ type: "string" }),
                    },
                },
            },
        };
        const { output, read } = await generate("global-names-request-params-", spec, {
            useSingleRequestParameter: true,
        });

        expect(importedFrom(read("services", "keys.service.ts"), "../models")).toContain("HkdfParams");

        expectModelReferencesBound(output);
        expectGeneratedCodeCompiles(output);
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
        const { output, read } = await generate("global-names-decorated-", spec, {
            naming: { models: { suffix: "Event" } },
        });

        expect(importedFrom(read("services", "things.service.ts"), "../models")).toEqual(
            expect.arrayContaining(["CustomEvent", "MessageEvent"]),
        );

        expectModelReferencesBound(output);
        expectGeneratedCodeCompiles(output);
    });
});

/**
 * The other way the language service gets a model wrong. A name it cannot
 * resolve it imports from the first module it finds exporting one — and rxjs
 * and Angular, which every generated file imports from already, export a
 * `Subscription` and a `Version`.
 */
describe("models named like an export of rxjs or Angular (#147)", () => {
    const spec = {
        openapi: "3.0.3",
        info,
        paths: {
            "/subscriptions/{id}": {
                get: {
                    tags: ["Billing"],
                    operationId: "getSubscription",
                    // A JSDoc on the first request-parameter interface: what
                    // the guessed import is removed in front of.
                    description: "Reads one subscription.",
                    parameters: [idParameter],
                    responses: ok(ref("Subscription")),
                },
                put: {
                    tags: ["Billing"],
                    operationId: "replaceSubscription",
                    parameters: [idParameter],
                    requestBody: jsonBody(ref("Subscription")),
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

    it("imports them from the models, and leaves the package's import as the generator wrote it", async () => {
        const { output, warnings, read } = await generate("package-names-", spec);

        const billing = read("services", "billing.service.ts");
        expect(importedFrom(billing, "../models")).toEqual(expect.arrayContaining(["Subscription", "Version"]));
        expect(importedFrom(billing, "rxjs")).toEqual(["Observable"]);
        expect(importedFrom(billing, "@angular/core")).not.toContain("Version");

        expectModelReferencesBound(output);
        expectGeneratedCodeCompiles(output);
        expect(warnings).toEqual([]);
    });

    it("imports them into the request-parameter interfaces the same way", async () => {
        const { output, read } = await generate("package-names-params-", spec, { useSingleRequestParameter: true });

        // No import from rxjs is left behind in a file that needs nothing from it.
        const requestParams = read("models", "request-params.ts");
        expect(importedFrom(requestParams, ".")).toContain("Subscription");
        expect(requestParams).not.toContain('from "rxjs"');

        expectModelReferencesBound(output);
        expectGeneratedCodeCompiles(output);
    });
});

/**
 * Names the generated code needs for itself. Importing the model there would
 * not repair a type, it would take the name away from the code that already
 * uses it — so the model is left out, and that is said.
 */
describe("models named like something the generated code uses itself (#147)", () => {
    const blobSpec = {
        openapi: "3.0.3",
        info,
        paths: {
            "/blobs/{id}": {
                get: { tags: ["Blobs"], operationId: "getBlob", parameters: [idParameter], responses: ok(ref("Blob")) },
            },
            "/blobs/{id}/content": {
                get: {
                    tags: ["Blobs"],
                    operationId: "downloadBlob",
                    parameters: [idParameter],
                    responses: {
                        "200": {
                            description: "OK",
                            content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
                        },
                    },
                },
            },
        },
        components: {
            schemas: { Blob: { type: "object", properties: { id: { type: "string" }, bytes: { type: "integer" } } } },
        },
    };

    it("keeps a built-in type the signatures name, and warns", async () => {
        const { output, warnings, read } = await generate("built-in-names-", blobSpec);

        // The download is a real Blob; importing the model would retype it.
        expect(importedFrom(read("services", "blobs.service.ts"), "../models")).not.toContain("Blob");

        const aboutBlob = warnings.filter((warning) => warning.includes('"Blob"'));
        expect(aboutBlob).toHaveLength(1);
        expect(aboutBlob[0]).toContain("built-in");
        expect(aboutBlob[0]).toContain("naming.models");

        expectModelReferencesBound(output, { except: ["Blob"] });
        expectGeneratedCodeCompiles(output);
    });

    it("has nothing to warn about once `naming.models` tells the two apart", async () => {
        const { output, warnings, read } = await generate("built-in-names-decorated-", blobSpec, {
            naming: { models: { suffix: "Dto" } },
        });

        expect(importedFrom(read("services", "blobs.service.ts"), "../models")).toContain("BlobDto");
        expect(warnings).toEqual([]);

        expectModelReferencesBound(output);
        expectGeneratedCodeCompiles(output);
    });

    it("keeps a global the method bodies use as a value, and warns", async () => {
        // The multipart body is built with `new FormData()`. An interface
        // imported under that name has no value to construct.
        const spec = {
            openapi: "3.0.3",
            info,
            paths: {
                "/forms/{id}": {
                    get: {
                        tags: ["Forms"],
                        operationId: "getForm",
                        parameters: [idParameter],
                        responses: ok(ref("FormData")),
                    },
                },
                "/forms": {
                    post: {
                        tags: ["Forms"],
                        operationId: "submitForm",
                        requestBody: {
                            content: {
                                "multipart/form-data": {
                                    schema: { type: "object", properties: { note: { type: "string" } } },
                                },
                            },
                        },
                        responses: { "204": { description: "No content" } },
                    },
                },
            },
            components: {
                schemas: { FormData: { type: "object", properties: { fields: { type: "integer" } } } },
            },
        };
        const { output, warnings, read } = await generate("value-names-", spec);

        const forms = read("services", "forms.service.ts");
        expect(forms).toContain("new FormData()");
        expect(importedFrom(forms, "../models")).not.toContain("FormData");
        expect(warnings.filter((warning) => warning.includes('"FormData"'))).toHaveLength(1);

        expectModelReferencesBound(output, { except: ["FormData"] });
        expectGeneratedCodeCompiles(output);
    });

    it("has nothing to say about a name it only uses with type arguments", async () => {
        // `Observable<T>` and `HttpEvent<T>` are in every service. No model
        // takes type arguments, so neither is a reference to these schemas —
        // which no operation names.
        const spec = {
            openapi: "3.0.3",
            info,
            paths: {
                "/wrappers": { get: { tags: ["Wrappers"], operationId: "getWrapper", responses: ok(ref("Wrapper")) } },
            },
            components: {
                schemas: {
                    Wrapper: { type: "object", properties: { source: ref("Observable"), last: ref("HttpEvent") } },
                    Observable: { type: "object", properties: { id: { type: "string" } } },
                    HttpEvent: { type: "object", properties: { id: { type: "string" } } },
                },
            },
        };
        const { output, warnings } = await generate("generic-names-", spec);

        expect(warnings).toEqual([]);
        expectModelReferencesBound(output);
        expectGeneratedCodeCompiles(output);
    });

    it("keeps a name the service imports for itself, and warns", async () => {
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
        const { output, warnings, read } = await generate("import-names-", spec);

        // A second import of the name would be a duplicate identifier.
        const params = read("services", "params.service.ts");
        expect(importedFrom(params, "@angular/common/http")).toContain("HttpParams");
        expect(importedFrom(params, "../models")).not.toContain("HttpParams");

        const aboutHttpParams = warnings.filter((warning) => warning.includes('"HttpParams"'));
        expect(aboutHttpParams).toHaveLength(1);
        expect(aboutHttpParams[0]).toContain("@angular/common/http");
        expect(aboutHttpParams[0]).toContain("naming.models");

        expectModelReferencesBound(output, { except: ["HttpParams"] });
        expectGeneratedCodeCompiles(output);
    });

    describe("the event type of a plain event stream", () => {
        // An event stream whose schema describes the payload emits events, and
        // the method is typed with the `ServerSentEvent` of the generated
        // `utils/http-stream.ts`. The models export one too here, and the
        // language service takes theirs.
        const spec = {
            openapi: "3.2.0",
            info,
            paths: {
                "/feed": {
                    get: {
                        tags: ["Feed"],
                        operationId: "watchFeed",
                        responses: {
                            "200": {
                                description: "OK",
                                content: { "text/event-stream": { itemSchema: ref("Entry") } },
                            },
                        },
                    },
                },
                "/feed/last": {
                    get: { tags: ["Feed"], operationId: "getLastEvent", responses: ok(ref("ServerSentEvent")) },
                },
            },
            components: {
                schemas: {
                    Entry: { type: "object", properties: { id: { type: "string" } } },
                    ServerSentEvent: { type: "object", properties: { topic: { type: "string" } } },
                },
            },
        };
        // The normalizer has a warning of its own about the stream, which names the type in backticks.
        const aboutTheName = (warnings: string[]) =>
            warnings.filter((warning) => warning.includes('Generated type "ServerSentEvent"'));

        it("is kept, and warns", async () => {
            const { output, warnings, read } = await generate("stream-event-names-", spec);

            // What the stream emits is the helper's event, whatever the schema of that name says.
            const feed = read("services", "feed.service.ts");
            expect(feed).toContain("watchFeed(options?: RequestOptions<'text'>): Observable<ServerSentEvent> {");
            expect(importedFrom(feed, "../utils/http-stream")).toContain("ServerSentEvent");
            expect(importedFrom(feed, "../models")).not.toContain("ServerSentEvent");

            expect(aboutTheName(warnings)).toHaveLength(1);
            expect(aboutTheName(warnings)[0]).toContain("../utils/http-stream");
            expect(aboutTheName(warnings)[0]).toContain("naming.models");

            // Not compiled as a whole: the root index re-exports both the models and
            // the helper, so it has the name twice. That collision is its own.
            expectModelReferencesBound(output, { except: ["ServerSentEvent"] });
        });

        it("has nothing to warn about once `naming.models` tells the two apart", async () => {
            const { output, warnings, read } = await generate("stream-event-names-decorated-", spec, {
                naming: { models: { suffix: "Dto" } },
            });

            const feed = read("services", "feed.service.ts");
            expect(importedFrom(feed, "../utils/http-stream")).toContain("ServerSentEvent");
            expect(importedFrom(feed, "../models")).toContain("ServerSentEventDto");
            expect(aboutTheName(warnings)).toEqual([]);

            expectModelReferencesBound(output);
            expectGeneratedCodeCompiles(output);
        });

        it("is the model's in a service that streams no plain events", async () => {
            // Nothing in this file is the helper's: the name is the schema's alone.
            const { paths, ...rest } = spec;
            const { read } = await generate("stream-event-names-elsewhere-", {
                ...rest,
                paths: {
                    "/feed": paths["/feed"],
                    "/archive/last": {
                        get: { tags: ["Archive"], operationId: "getArchived", responses: ok(ref("ServerSentEvent")) },
                    },
                },
            });

            const archive = read("services", "archive.service.ts");
            expect(importedFrom(archive, "../models")).toContain("ServerSentEvent");
            expect(archive).not.toContain("../utils/http-stream");
        });
    });
});

/**
 * The built-in types named without type arguments are a list, because nothing
 * in a generated file says whether a `Blob` is the built-in or a schema of
 * that name. A list can fall behind the emitters: a built-in they start to
 * name and the list does not know would be imported as a model wherever a
 * spec has a schema called that.
 */
describe("the built-in types the generated code names as they stand (#147)", () => {
    it("are all ones a model is not imported as", async () => {
        const named = new Set<string>();
        for (const fixture of ["swagger-2.0", "openapi-3.0", "openapi-3.1", "openapi-3.2", "edge-cases"] as const) {
            const output = outputDirs.create(`built-ins-${fixture}-`);
            await generateFromConfig({
                input: fixturePath(fixture),
                output,
                // Dates as `Date`, and the parameters in interfaces of their own.
                options: {
                    dateType: "Date",
                    enumStyle: "enum",
                    generateServices: true,
                    useSingleRequestParameter: true,
                },
                plugins: [HttpResourcePlugin],
            });
            bareBuiltInTypeReferences(output).forEach((name) => named.add(name));
        }

        // Guards the guard: an empty scan would pass whatever the list says.
        expect([...named]).toContain("Blob");
        expect([...named].filter((name) => !EMITTED_BUILT_IN_TYPES.has(name))).toEqual([]);
    });
});
