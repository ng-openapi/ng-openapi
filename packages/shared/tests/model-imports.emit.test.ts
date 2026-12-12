import { Project, SourceFile } from "ts-morph";
import { describe, expect, it } from "vitest";
import type { ModelImportSource } from "../src";
import { collidingNames, emitMissingImports, emittedBuiltInTypes, getModelTypeNames, modelImportSource } from "../src";

/**
 * `source` is the file the way a generator leaves it, its own imports
 * included. `languageService` stands in for `fixMissingImports()`: the edits
 * it would make, which here depend on nothing outside the test. `models` is
 * what differs from a service of a client that types its dates as `Date`.
 */
function emit(
    source: string,
    modelNames: string[],
    languageService: (sourceFile: SourceFile) => void = () => undefined,
    models: Partial<ModelImportSource> = {},
) {
    const project = new Project({ useInMemoryFileSystem: true });
    const sourceFile = project.createSourceFile("/out/services/things.service.ts", source);
    const warnings: string[] = [];
    emitMissingImports(
        sourceFile,
        { names: new Set(modelNames), builtIns: emittedBuiltInTypes("Date"), moduleSpecifier: "../models", ...models },
        (message) => warnings.push(message),
        () => languageService(sourceFile),
    );
    return { text: sourceFile.getFullText(), warnings };
}

const imports = (text: string) => text.split("\n").filter((line) => line.startsWith("import "));
const addImport = (moduleSpecifier: string, ...namedImports: string[]) => {
    return (sourceFile: SourceFile) => {
        const existing = sourceFile.getImportDeclaration(moduleSpecifier);
        if (existing) {
            existing.addNamedImports(namedImports);
        } else {
            sourceFile.addImportDeclaration({ namedImports, moduleSpecifier });
        }
    };
};

describe("emitMissingImports", () => {
    it("runs the language service's fix before it looks at the file", () => {
        const { text, warnings } = emit(
            "export declare function get(): Pet;\n",
            ["Pet"],
            addImport("../models", "Pet"),
        );

        expect(imports(text)).toEqual(['import { Pet } from "../models";']);
        expect(warnings).toEqual([]);
    });

    it("imports a model the language service took for a global", () => {
        const { text, warnings } = emit("export declare function get(): Document;\n", ["Document"]);

        expect(imports(text)).toEqual(['import { Document } from "../models";']);
        expect(warnings).toEqual([]);
    });

    it("adds to the models import that is already there, in order of first use", () => {
        const { text } = emit(
            [
                'import { Observable } from "rxjs";',
                "export declare function list(options?: RequestOptions): Observable<Array<Event>>;",
                "export declare function get(): Observable<Pet | Document>;",
                "export declare function next(): Observable<Event>;",
            ].join("\n"),
            ["Pet", "Document", "Event"],
            addImport("../models", "RequestOptions", "Pet"),
        );

        expect(imports(text)).toEqual([
            'import { Observable } from "rxjs";',
            'import { RequestOptions, Pet, Event, Document } from "../models";',
        ]);
    });

    it("reads a model out of type arguments, casts and method bodies", () => {
        const { text } = emit(
            [
                "declare function stream<T>(): T;",
                "export function read(text: string) {",
                "    const first = JSON.parse(text) as Document;",
                "    return [first, stream<Event>()];",
                "}",
            ].join("\n"),
            ["Document", "Event"],
        );

        expect(imports(text)).toEqual(['import { Document, Event } from "../models";']);
    });

    it("leaves a file alone that references no model", () => {
        const untouched = "export declare function get(): Node;\n";

        expect(emit(untouched, ["Document"])).toEqual({ text: untouched, warnings: [] });
    });

    it("takes a file inside the models directory for the models barrel", () => {
        // What the language service writes from next to a per-type model file.
        const { text, warnings } = emit(
            "export interface GetParams { body: Document }\n",
            ["Document"],
            addImport("./document", "Document"),
            { moduleSpecifier: "." },
        );

        expect(imports(text)).toEqual(['import { Document } from "./document";']);
        expect(warnings).toEqual([]);
    });

    it("does not count a mention in a comment, a string or a property name", () => {
        const untouched = [
            "/** Returns the {@link Document}. @param {Event} input */",
            "export function get(input: { Document: string }) {",
            '    return input.Document + "Document";',
            "}",
            "",
        ].join("\n");

        expect(emit(untouched, ["Document", "Event"])).toEqual({ text: untouched, warnings: [] });
    });

    it("does not count a type parameter of the same name", () => {
        const untouched = "export declare function revive<T>(value: T): T;\n";

        expect(emit(untouched, ["T"])).toEqual({ text: untouched, warnings: [] });
    });

    describe("a model the language service imported from somewhere else", () => {
        it("is taken out of that import and imported from the models", () => {
            const { text, warnings } = emit(
                'import { Observable } from "rxjs";\nexport declare function get(): Observable<Subscription>;\n',
                ["Subscription"],
                addImport("rxjs", "Subscription"),
            );

            expect(imports(text)).toEqual([
                'import { Observable } from "rxjs";',
                'import { Subscription } from "../models";',
            ]);
            expect(warnings).toEqual([]);
        });

        it("takes the import with it when it was all of it", () => {
            const { text, warnings } = emit(
                "export declare function get(): Version | Pet;\n",
                ["Version", "Pet"],
                (sourceFile) => {
                    addImport("@angular/core", "Version")(sourceFile);
                    addImport("../models", "Pet")(sourceFile);
                },
            );

            expect(imports(text)).toEqual(['import { Pet, Version } from "../models";']);
            expect(warnings).toEqual([]);
        });
    });

    describe("a name the generated code uses itself", () => {
        it("stays with the import the generator wrote, and that is reported", () => {
            const source =
                'import { HttpParams } from "@angular/common/http";\nexport declare function get(): HttpParams;\n';
            const { text, warnings } = emit(source, ["HttpParams"]);

            expect(text).toBe(source);
            expect(warnings).toHaveLength(1);
            expect(warnings[0]).toContain('"HttpParams"');
            expect(warnings[0]).toContain('an import (from "@angular/common/http")');
            expect(warnings[0]).toContain("naming.models");
        });

        it("stays with a declaration of the file", () => {
            const source = "export class PetsService { self(): PetsService { return this; } }\n";
            const { text, warnings } = emit(source, ["PetsService"]);

            expect(text).toBe(source);
            expect(warnings).toHaveLength(1);
            expect(warnings[0]).toContain("a declaration");
        });

        // Written out, not read from the list: a name that drops off it has to fail here.
        it.each(["ArrayBuffer", "Blob", "Date"])("stays with the built-in type %s", (name) => {
            const source = `export declare function get(): ${name};\n`;
            const { text, warnings } = emit(source, [name]);

            expect(text).toBe(source);
            expect(warnings).toHaveLength(1);
            expect(warnings[0]).toContain("a built-in");
        });

        it("has `Date` for a model where dates are typed as strings", () => {
            // No signature of such a client names the built-in, so nothing is retyped.
            const { text, warnings } = emit("export declare function get(at: string): Date;\n", ["Date"], undefined, {
                builtIns: emittedBuiltInTypes("string"),
            });

            expect(imports(text)).toEqual(['import { Date } from "../models";']);
            expect(warnings).toEqual([]);
        });

        it("stays with a global the file uses as a value", () => {
            const source = [
                "export function send(): FormData {",
                "    const formData = new FormData();",
                "    formData.append('n', String(1));",
                "    return formData;",
                "}",
                "",
            ].join("\n");
            const { text, warnings } = emit(source, ["FormData", "String"]);

            // `String` is used as a value only, never as a type: nothing to import, nothing to say.
            expect(text).toBe(source);
            expect(warnings).toHaveLength(1);
            expect(warnings[0]).toContain('"FormData"');
            expect(warnings[0]).toContain("a built-in");
        });

        // Each has a reference to the model as well, or the file is left before a value is looked for.
        const reference = "export declare function get(): FormData;\n";

        it.each([
            ["a shorthand property", "export const form = { FormData };\n"],
            ["the left of a property access", "export const append = FormData.prototype.append;\n"],
            ["an argument", "export const taken = String(FormData);\n"],
        ])("counts %s as a use of the value", (_position, statement) => {
            const { text, warnings } = emit(reference + statement, ["FormData"]);

            expect(text).toBe(reference + statement);
            expect(warnings).toHaveLength(1);
            expect(warnings[0]).toContain("a built-in");
        });

        it.each([
            ["a property key", "export const form = { FormData: 1 };\n"],
            ["a member", "export class Form { FormData = 1; }\n"],
            ["the right of a property access", "export const read = (form: any) => form.FormData;\n"],
            ["a link in a comment", "/** Appends like {@link FormData.append}. */\nexport const noted = 1;\n"],
            ["a type in a comment", "/** @param {FormData} form what is sent */\nexport function send(form: any) {}\n"],
        ])("does not count %s as one", (_position, statement) => {
            const { text, warnings } = emit(reference + statement, ["FormData"]);

            expect(imports(text)).toEqual(['import { FormData } from "../models";']);
            expect(warnings).toEqual([]);
        });
    });

    describe("a request-parameter interface", () => {
        const requestParameters = new Set(["HkdfParams", "HttpParams"]);

        it("is imported like a model", () => {
            // `HkdfParams` is a WebCrypto dictionary in the DOM's types.
            const { text, warnings } = emit(
                "export declare function hkdf(request: HkdfParams): void;\n",
                [],
                undefined,
                {
                    requestParameters,
                },
            );

            expect(imports(text)).toEqual(['import { HkdfParams } from "../models";']);
            expect(warnings).toEqual([]);
        });

        it("that the file cannot import is reported with a way out that works for it", () => {
            const source =
                'import { HttpParams } from "@angular/common/http";\n' +
                "export declare function http(request: HttpParams): void;\n";
            const { text, warnings } = emit(source, [], undefined, { requestParameters });

            expect(text).toBe(source);
            expect(warnings).toHaveLength(1);
            expect(warnings[0]).toContain('Request-parameter interface "HttpParams"');
            expect(warnings[0]).toContain('an import (from "@angular/common/http")');
            // Named by its operation: decorating the schemas leaves it as it is.
            expect(warnings[0]).toContain("operationId");
            expect(warnings[0]).not.toContain("naming.models");
        });
    });

    describe("a name the generated code only uses with type arguments", () => {
        // No model takes type arguments, so `Array<T>` and `Observable<T>` are not references to one.
        const generic = [
            'import { Observable } from "rxjs";',
            "export declare function list(filter: Record<string, any>): Observable<Array<string>>;",
            "",
        ].join("\n");

        it("is not a reference to a model of that name", () => {
            expect(emit(generic, ["Array", "Record", "Observable"])).toEqual({ text: generic, warnings: [] });
        });

        it("collides with the model once the same file references that too", () => {
            const { text, warnings } = emit(generic + "export declare function get(): Record | Observable;\n", [
                "Array",
                "Record",
                "Observable",
            ]);

            expect(imports(text)).toEqual(['import { Observable } from "rxjs";']);
            expect(warnings.map((warning) => warning.slice(0, warning.indexOf(" has")))).toEqual([
                'Generated type "Record"',
                'Generated type "Observable"',
            ]);
        });

        it("leaves the name to the model in a file that has no such use", () => {
            const { text, warnings } = emit("export declare function get(): Record;\n", ["Record"]);

            expect(imports(text)).toEqual(['import { Record } from "../models";']);
            expect(warnings).toEqual([]);
        });
    });

    it("imports the models it can and reports the ones it cannot, in one pass", () => {
        const { text, warnings } = emit(
            "export declare function get(): Array<Document>;\nexport declare function file(): Blob;\n",
            ["Document", "Blob"],
        );

        expect(imports(text)).toEqual(['import { Document } from "../models";']);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('"Blob"');
    });

    it("gives the same warning for the same collision in every file", () => {
        const first = emit("export declare function a(): Blob;\n", ["Blob"]);
        const second = emit("export declare function b(x: Blob): void;\n", ["Blob"]);

        // The run's warning sink drops repeats, so one collision is reported once.
        expect(first.warnings).toEqual(second.warnings);
    });
});

describe("getModelTypeNames", () => {
    it("names every definition the way a reference to it is rendered", () => {
        expect([...getModelTypeNames({ Document: {}, "user-profile": {}, "api.response": {} })]).toEqual([
            "Document",
            "UserProfile",
            "ApiResponse",
        ]);
    });

    it("applies the model naming decoration", () => {
        expect([...getModelTypeNames({ Custom: {} }, { prefix: "Api", suffix: "Event" })]).toEqual(["ApiCustomEvent"]);
    });
});

describe("emittedBuiltInTypes", () => {
    it("has `Date` only where dates are typed with it", () => {
        expect([...emittedBuiltInTypes("Date")].sort()).toEqual(["ArrayBuffer", "Blob", "Date"]);
        expect([...emittedBuiltInTypes("string")].sort()).toEqual(["ArrayBuffer", "Blob"]);
    });
});

describe("modelImportSource", () => {
    it("takes the names and the built-in types from the config", () => {
        const models = modelImportSource(
            { Custom: {} },
            { options: { dateType: "string", naming: { models: { suffix: "Event" } } } },
            "../models",
        );

        expect([...models.names]).toEqual(["CustomEvent"]);
        expect(models.builtIns.has("Date")).toBe(false);
        expect(models.moduleSpecifier).toBe("../models");
    });
});

describe("collidingNames", () => {
    it("reads back every name a file reported, whatever it collided with", () => {
        const ownImport = 'import { HttpParams, QueryParams } from "./own";\n';
        const warnings = [
            ...emit(ownImport + "export declare function a(): HttpParams;\n", ["HttpParams"]).warnings,
            ...emit("export class PetsService { self(): PetsService { return this; } }\n", ["PetsService"]).warnings,
            ...emit("export declare function b(): Blob;\n", ["Blob"]).warnings,
            ...emit(ownImport + "export declare function c(request: QueryParams): void;\n", [], undefined, {
                requestParameters: new Set(["QueryParams"]),
            }).warnings,
        ];

        // One of each: an import, a declaration, a built-in, a request-parameter interface.
        expect(warnings).toHaveLength(4);
        expect([...collidingNames(warnings)]).toEqual(["HttpParams", "PetsService", "Blob", "QueryParams"]);
    });

    it("takes no other warning for one", () => {
        const others = [
            'Request-parameter interface "GetPetParams" is already taken; the parameters of "getPet" in Pets are ' +
                'exposed as "PetsGetPetParams". Renaming the operationId keeps the type name stable.',
            "No API paths found in the specification",
        ];

        expect([...collidingNames(others)]).toEqual([]);
    });
});
