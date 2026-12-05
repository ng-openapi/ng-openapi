import { describe, expect, it } from "vitest";
import {
    defaultContentType,
    emitDefaultHeadersMerge,
    emitHeaders,
    emitMultipartFormData,
    emitQueryParams,
    emitResponseTypeOption,
    emitSequenceParser,
    emitSequenceStreamOperator,
    emitSignalAwareQueryParams,
    emitUrlConstruction,
    emitUrlEncodedFormBody,
    emitUrlExpression,
    getStreamItemType,
    joinRequestOptionEntries,
    SERVER_SENT_EVENT_TYPE,
    signalAwareParamValue,
    streamsPlainEvents,
} from "@ng-openapi/shared";
import { camelCase } from "@ng-openapi/shared";
import type { ArgumentNames, Parameter } from "@ng-openapi/shared";

const pathParam = (name: string): Parameter => ({ name, in: "path" }) as Parameter;
const queryParam = (name: string): Parameter => ({ name, in: "query" }) as Parameter;
/** A resolved argument-name map for the given wire names, identity-mapped. */
const names = (...wireNames: string[]): ArgumentNames => {
    const identifiers = new Map(wireNames.map((wireName) => [wireName, camelCase(wireName)]));
    return {
        of: (wireName) => identifiers.get(wireName) ?? camelCase(wireName),
        all: [...identifiers.values()],
        renamed: [],
        merged: [],
    };
};

describe("url emission", () => {
    it("substitutes path params with camelCased identifiers", () => {
        expect(emitUrlConstruction("/pets/{pet_id}", [pathParam("pet_id")], names("pet_id"))).toBe(
            "const url = `${this.basePath}/pets/${petId}`;",
        );
    });

    it("leaves paths without params untouched", () => {
        expect(emitUrlExpression("/pets", [], names())).toBe("`${this.basePath}/pets`");
    });

    it("supports the signal-aware read for path params", () => {
        expect(emitUrlExpression("/pets/{id}", [pathParam("id")], names("id"), signalAwareParamValue)).toBe(
            "`${this.basePath}/pets/${typeof id === 'function' ? id() : id}`",
        );
    });
});

describe("url emission: a value that is the whole query string", () => {
    const url = (
        queryString: Parameters<typeof emitUrlExpression>[4],
        paramValue = (identifier: string) => identifier,
    ) => emitUrlExpression("/items/{id}", [pathParam("id")], names("id"), paramValue, queryString);

    it("appends a required text value, percent-encoded", () => {
        expect(url({ value: "selector", kind: "text", required: true })).toBe(
            "`${this.basePath}/items/${id}?${encodeURIComponent(selector)}`",
        );
    });

    it("appends a JSON value as its JSON text", () => {
        expect(url({ value: "criteria", kind: "json", required: true })).toBe(
            "`${this.basePath}/items/${id}?${encodeURIComponent(JSON.stringify(criteria))}`",
        );
    });

    it("appends nothing, not even the question mark, for an optional value that is left out", () => {
        expect(url({ value: "criteria", kind: "json", required: false })).toBe(
            "`${this.basePath}/items/${id}${criteria == null ? '' : '?' + " +
                "encodeURIComponent(JSON.stringify(criteria))}`",
        );
    });

    it("leaves the path-parameter read to the caller's strategy and takes the value as given", () => {
        expect(url({ value: "selectorValue", kind: "text", required: true }, signalAwareParamValue)).toBe(
            "`${this.basePath}/items/${typeof id === 'function' ? id() : id}?${encodeURIComponent(selectorValue)}`",
        );
    });

    it("adds it to the statement the service emits", () => {
        expect(emitUrlConstruction("/items", [], names(), { value: "q", kind: "text", required: true })).toBe(
            "const url = `${this.basePath}/items?${encodeURIComponent(q)}`;",
        );
        expect(emitUrlConstruction("/items", [], names())).toBe("const url = `${this.basePath}/items`;");
    });
});

describe("sequence readers", () => {
    it("names the stream operator of each format, typed with the item", () => {
        expect(emitSequenceStreamOperator("json-lines", "Order")).toBe("streamJsonLines<Order>()");
        expect(emitSequenceStreamOperator("json-seq", "Array<string>")).toBe("streamJsonSequence<Array<string>>()");
        expect(emitSequenceStreamOperator("event-stream", "OrderEvent")).toBe("streamServerSentEvents<OrderEvent>()");
    });

    it("names the parser of each format", () => {
        expect(emitSequenceParser("json-lines")).toBe("parseJsonLines");
        expect(emitSequenceParser("json-seq")).toBe("parseJsonSequence");
        expect(emitSequenceParser("event-stream")).toBe("parseServerSentEvents");
    });

    it("types the items of a stream, and nothing for a response that is not one", () => {
        const config = { options: { dateType: "string" as const } };
        const stream = { format: "json-lines" as const, contentType: "application/jsonl" };

        expect(getStreamItemType({ ...stream, itemSchema: { $ref: "#/components/schemas/Order" } }, config)).toBe(
            "Order",
        );
        expect(getStreamItemType({ ...stream, itemSchema: { type: "string", nullable: true } }, config)).toBe(
            "string | null",
        );
        // Declared complete, or no sequence at all.
        expect(getStreamItemType(stream, config)).toBeUndefined();
        expect(getStreamItemType(undefined, config)).toBeUndefined();
    });

    it("says which operations name the event type, for the file to import it", () => {
        const config = { options: { dateType: "string" as const } };
        const events = { format: "event-stream" as const, contentType: "text/event-stream" };
        const plain = { ...events, itemSchema: { type: "object" as const }, itemsArePlainEvents: true };
        // An event the spec describes is a schema, imported like any other.
        const described = { ...events, itemSchema: { $ref: "#/components/schemas/OrderEvent" } };

        expect(getStreamItemType(plain, config)).toBe(SERVER_SENT_EVENT_TYPE);
        expect(streamsPlainEvents({ responseSequence: plain })).toBe(true);
        expect(streamsPlainEvents({ responseSequence: described })).toBe(false);
        expect(streamsPlainEvents({ responseSequence: undefined })).toBe(false);
    });
});

describe("query-params emission", () => {
    it("returns empty string for no query params", () => {
        expect(emitQueryParams([], names())).toBe("");
        expect(emitSignalAwareQueryParams([], names())).toBe("");
    });

    it("emits an HttpParamsBuilder block per param", () => {
        const block = emitQueryParams([queryParam("page_size")], names("page_size"));
        expect(block).toContain("let params = new HttpParams();");
        expect(block).toContain("if (pageSize != null)");
        expect(block).toContain("HttpParamsBuilder.addToHttpParams(params, pageSize, 'page_size')");
    });

    it("reads each param once through the signal-aware variant", () => {
        const block = emitSignalAwareQueryParams([queryParam("limit")], names("limit"));
        expect(block).toContain("const limitValue = typeof limit === 'function' ? limit() : limit;");
        expect(block).toContain("HttpParamsBuilder.addToHttpParams(params, limitValue, 'limit')");
    });
});

describe("headers emission", () => {
    it("normalizes caller headers from the given options expression", () => {
        const block = emitHeaders({ optionsExpression: "options" });
        expect(block).toContain("if (options?.headers instanceof HttpHeaders)");
        expect(block).toContain("headers = new HttpHeaders(options?.headers);");
    });

    it("adds configured default headers guarded by has()", () => {
        const block = emitHeaders({ optionsExpression: "options", customHeaders: { "X-Api-Key": "secret" } });
        expect(block).toContain("if (!headers.has('X-Api-Key'))");
        expect(block).toContain("headers = headers.set('X-Api-Key', 'secret');");
    });

    it("advertises the spec-derived Accept value guarded by has()", () => {
        const block = emitHeaders({
            optionsExpression: "options",
            accept: "application/vnd.users+json;version=1.0",
        });
        expect(block).toContain("if (!headers.has('Accept'))");
        expect(block).toContain("headers = headers.set('Accept', 'application/vnd.users+json;version=1.0');");
    });

    it("omits the Accept block when no accept value is given", () => {
        const block = emitHeaders({ optionsExpression: "options" });
        expect(block).not.toContain("Accept");
    });

    it("applies content-type rules in priority order", () => {
        const multipart = emitHeaders({
            optionsExpression: "options",
            contentType: { isMultipart: true, isUrlEncoded: false },
        });
        expect(multipart).toContain("headers.delete('Content-Type')");

        const urlEncoded = emitHeaders({
            optionsExpression: "options",
            contentType: {
                isMultipart: false,
                isUrlEncoded: true,
                bodyContentType: "application/x-www-form-urlencoded",
            },
        });
        expect(urlEncoded).toContain("// Set Content-Type for URL-encoded form data");
        expect(urlEncoded).toContain("'application/x-www-form-urlencoded'");

        const json = emitHeaders({
            optionsExpression: "options",
            contentType: { isMultipart: false, isUrlEncoded: false, bodyContentType: "application/json" },
        });
        expect(json).toContain("// Set Content-Type for JSON requests if not already set");
        expect(json).toContain("headers = headers.set('Content-Type', 'application/json');");

        const bodyless = emitHeaders({
            optionsExpression: "options",
            contentType: { isMultipart: false, isUrlEncoded: false },
        });
        expect(bodyless).not.toContain("Content-Type");
    });

    it("declares the content type the body is written under in the spec, as spec text", () => {
        const mergePatch = emitHeaders({
            optionsExpression: "options",
            contentType: { isMultipart: false, isUrlEncoded: false, bodyContentType: "application/merge-patch+json" },
        });
        expect(mergePatch).toContain("// Set the Content-Type the request body is declared with, if not already set");
        expect(mergePatch).toContain("if (!headers.has('Content-Type')) {");
        expect(mergePatch).toContain("headers = headers.set('Content-Type', 'application/merge-patch+json');");

        // A media type parameter may be a quoted string: it cannot end the literal.
        const quoted = emitHeaders({
            optionsExpression: "options",
            contentType: { isMultipart: false, isUrlEncoded: false, bodyContentType: "text/plain; note='x'" },
        });
        expect(quoted).toContain("headers.set('Content-Type', 'text/plain; note=\\'x\\'');");
    });

    it("decides the Content-Type a request declares in one place, for every client", () => {
        const body = (isMultipart: boolean, isUrlEncoded: boolean, bodyContentType?: string) =>
            defaultContentType({ isMultipart, isUrlEncoded, bodyContentType });

        expect(body(false, false, "application/json")).toBe("application/json");
        expect(body(false, false, "text/plain; charset=utf-8")).toBe("text/plain; charset=utf-8");
        // A urlencoded form keeps its header even when it has no field to send.
        expect(body(false, true, "application/x-www-form-urlencoded")).toBe("application/x-www-form-urlencoded");
        expect(body(false, true)).toBe("application/x-www-form-urlencoded");
        // Only the browser can write a multipart header.
        expect(body(true, false)).toBeUndefined();
        expect(body(true, true)).toBeUndefined();
        // No body is sent, or its type is the Blob's to state.
        expect(body(false, false)).toBeUndefined();
    });
});

describe("default-headers merge (http-resource)", () => {
    it("handles both HttpHeaders and plain-record callers without casts", () => {
        const block = emitDefaultHeadersMerge("requestOptions", { "X-Api-Key": "secret" });
        expect(block).toContain("let headers = requestOptions?.headers;");
        expect(block).toContain("if (headers instanceof HttpHeaders)");
        expect(block).toContain("if (!headers.has('X-Api-Key'))");
        expect(block).toContain("headers = { 'X-Api-Key': 'secret', ...headers };");
        expect(block).not.toContain(" as ");
    });

    it("stays valid with no default to add", () => {
        const block = emitDefaultHeadersMerge("requestOptions", {});
        expect(block).toContain("headers = { ...headers };");
        expect(block).not.toContain("Add default headers");
    });

    it("removes Content-Type from both shapes for a multipart body, after merging the defaults", () => {
        const block = emitDefaultHeadersMerge("requestOptions", { "X-Api-Key": "secret" }, { dropContentType: true });
        expect(block).toContain("if (!headers.has('X-Api-Key'))");
        expect(block).toContain("headers = headers.delete('Content-Type');");
        // The record is matched by name the way HttpHeaders matches one.
        expect(block).toContain(
            "headers = Object.fromEntries(Object.entries({ 'X-Api-Key': 'secret', ...headers })" +
                ".filter(([name]) => name.toLowerCase() !== 'content-type'));",
        );
        expect(block.indexOf("headers.has('X-Api-Key')")).toBeLessThan(block.indexOf("headers.delete('Content-Type')"));
        expect(block).not.toContain(" as ");
    });

    it("removes Content-Type for a multipart body even with no default to add", () => {
        const block = emitDefaultHeadersMerge("requestOptions", {}, { dropContentType: true });
        expect(block).not.toContain("Add default headers");
        expect(block).not.toContain("headers.has(");
        expect(block).toContain("headers = headers.delete('Content-Type');");
        expect(block).toContain("Object.entries({ ...headers })");
    });
});

describe("form-body emission", () => {
    const multipart: Parameters<typeof emitMultipartFormData>[0] = {
        bodyKind: "multipart",
        formDataFields: ["file", "user-name", "attachments", "tags"],
        formDataSchema: {
            properties: {
                file: { type: "string", format: "binary" },
                "user-name": { type: "string" },
                attachments: { type: "array", items: { type: "string", format: "binary" } },
                tags: { type: "array", items: { type: "string" } },
            },
        },
    };
    const urlEncoded: Parameters<typeof emitUrlEncodedFormBody>[0] = {
        bodyKind: "urlencoded",
        urlEncodedFields: ["grant_type", "scope"],
        urlEncodedSchema: {
            properties: { grant_type: { type: "string" }, scope: { type: "array", items: { type: "string" } } },
        },
    };

    it("appends multipart fields to the container the caller names: files as they are, the rest stringified", () => {
        const block = emitMultipartFormData(multipart, names(...multipart.formDataFields), { container: "formData" });
        expect(block).toContain("const formData = new FormData();");
        expect(block).toContain("formData.append('file', file);");
        // The wire name stays in the literal; only the identifier is an expression.
        expect(block).toContain("formData.append('user-name', String(userName));");
        expect(block).toMatch(/attachments\.forEach\(\(item\) => \{[^}]*formData\.append\('attachments', item\);/);
        expect(block).toMatch(/tags\.forEach\(\(item\) => \{[^}]*formData\.append\('tags', String\(item\)\);/);
    });

    it("appends urlencoded fields, skipping null as well as undefined", () => {
        const block = emitUrlEncodedFormBody(urlEncoded, names(...urlEncoded.urlEncodedFields), {
            container: "formBody",
        });
        expect(block).toContain("const formBody = new URLSearchParams();");
        expect(block).toContain("if (grantType !== undefined && grantType !== null) {");
        expect(block).toContain("formBody.append('grant_type', String(grantType));");
        expect(block).toMatch(/scope\.forEach\(\(item\) => \{[^}]*formBody\.append\('scope', String\(item\)\);/);
    });

    it("reads each field once before testing it when the arguments may be signals", () => {
        const block = emitMultipartFormData(multipart, names(...multipart.formDataFields), {
            container: "payload",
            signalAware: true,
        });
        expect(block).toContain("const payload = new FormData();");
        expect(block).toContain(`const fileField = ${signalAwareParamValue("file")};`);
        expect(block).toContain("if (fileField !== undefined) {");
        expect(block).toContain("payload.append('file', fileField);");
        expect(block).toContain(`const tagsField = ${signalAwareParamValue("tags")};`);
        expect(block).toContain("tagsField.forEach((item) => {");
        // Nothing reads the argument a second time.
        expect(block.match(/typeof file === 'function'/g)).toHaveLength(1);
    });

    it("keeps a signal-aware temp clear of the arguments it shares a scope with", () => {
        const block = emitUrlEncodedFormBody(
            { bodyKind: "urlencoded", urlEncodedFields: ["scope", "scopeField"], urlEncodedSchema: { properties: {} } },
            names("scope", "scopeField"),
            { container: "formBody", signalAware: true },
        );
        expect(block).toContain(`const scopeField2 = ${signalAwareParamValue("scope")};`);
        expect(block).toContain(`const scopeFieldField = ${signalAwareParamValue("scopeField")};`);
    });

    it("emits nothing for an operation that sends another body, or a form without fields", () => {
        const options = { container: "formData" };
        expect(emitMultipartFormData({ ...multipart, bodyKind: "json" }, names(), options)).toBe("");
        expect(emitMultipartFormData({ ...multipart, bodyKind: undefined }, names(), options)).toBe("");
        expect(emitUrlEncodedFormBody({ ...urlEncoded, bodyKind: "multipart" }, names(), options)).toBe("");
        expect(emitUrlEncodedFormBody({ ...urlEncoded, bodyKind: undefined }, names(), options)).toBe("");
    });
});

describe("request-option entries", () => {
    it("pins non-JSON response types and stays silent for json", () => {
        expect(emitResponseTypeOption("json")).toBe("");
        expect(emitResponseTypeOption("blob")).toBe("responseType: 'blob'");
    });

    it("drops empty entries and entries whose value is undefined", () => {
        expect(joinRequestOptionEntries(["headers", "", "reportProgress: undefined", "params"])).toBe(
            "headers,\n  params",
        );
    });

    it("keeps an entry that only mentions undefined", () => {
        const url = "url: `${this.basePath}/undefined-items${q == null ? '' : '?' + encodeURIComponent(q)}`";
        expect(joinRequestOptionEntries([url, "body: undefinedValue", "context: undefined"])).toBe(
            `${url},\n  body: undefinedValue`,
        );
    });
});
