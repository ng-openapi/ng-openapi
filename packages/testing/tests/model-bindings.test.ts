import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bareBuiltInTypeReferences, expectModelReferencesBound, unboundModelReferences } from "../src";

/**
 * A model bound to the wrong declaration compiles, so this helper is the only
 * thing that sees one. Every test that calls it on generated code expects it
 * to pass, and one that stopped reporting would pass them all. Tested
 * directly instead, on output written by hand.
 */

const tmpRoot = join(process.cwd(), "tmp", "ng-openapi-tests");
mkdirSync(tmpRoot, { recursive: true });
const dirs: string[] = [];

afterAll(() => {
    for (const dir of dirs) {
        try {
            rmSync(dir, { recursive: true, force: true });
        } catch {
            // best-effort cleanup
        }
    }
});

const emptyOutput = (): string => {
    const dir = mkdtempSync(join(tmpRoot, "bindings-"));
    dirs.push(dir);
    return dir;
};

/** `Document` and `Blob` are globals of the DOM's types as well. `Pet` and `Wrapper` are not. */
const MODELS = [
    "export interface Document { id: string }",
    "export interface Blob { id: string }",
    "export interface Pet { name: string }",
    "export interface Wrapper { value: string }",
    "",
].join("\n");

/** An output directory with the models barrel and `files`, each under its path in the output. */
const withFiles = (files: Record<string, string>): string => {
    const dir = emptyOutput();
    for (const [name, source] of Object.entries({ "models/index.ts": MODELS, ...files })) {
        mkdirSync(dirname(join(dir, name)), { recursive: true });
        writeFileSync(join(dir, name), source);
    }
    return dir;
};

const UNIMPORTED = "export declare function get(): Document;\n";
const IMPORTED = 'import { Document, Pet } from "../models";\nexport declare function get(pet: Pet): Document;\n';

describe("unboundModelReferences", () => {
    it("has nothing to report when every reference is imported from the models", () => {
        expect(unboundModelReferences(withFiles({ "services/pets.service.ts": IMPORTED }))).toEqual([]);
    });

    it("reports a model the file left bound to a global", () => {
        expect(unboundModelReferences(withFiles({ "services/pets.service.ts": UNIMPORTED }))).toEqual([
            "services/pets.service.ts: Document is bound to lib.dom.d.ts",
        ]);
    });

    it("reports a model the file imported from somewhere else", () => {
        const output = withFiles({
            "vendor/rx.ts": "export interface Pet { unsubscribe(): void }\n",
            "services/pets.service.ts": 'import { Pet } from "../vendor/rx";\nexport declare function get(): Pet;\n',
        });

        expect(unboundModelReferences(output)).toEqual(["services/pets.service.ts: Pet is bound to rx.ts"]);
    });

    it("reports a model the file left bound to nothing", () => {
        const output = withFiles({ "services/pets.service.ts": "export declare function get(): Pet;\n" });

        expect(unboundModelReferences(output)).toEqual(["services/pets.service.ts: Pet is unresolved"]);
    });

    it.each(["services/pets.service.ts", "resources/pets.resource.ts", "models/request-params.ts"])(
        "looks at %s",
        (file) => {
            expect(unboundModelReferences(withFiles({ [file]: UNIMPORTED }))).toEqual([
                `${file}: Document is bound to lib.dom.d.ts`,
            ]);
        },
    );

    it("does not look at a file that names built-ins for itself and never a model", () => {
        const output = withFiles({
            "services/pets.service.ts": IMPORTED,
            "utils/file-download.ts": "export declare function download(blob: Blob): void;\n",
            "providers.ts": "export declare const root: Document;\n",
            // The property means the built-in, which the file is right not to import.
            "models/order.ts": "export interface Order { attachment?: Blob }\n",
        });

        expect(unboundModelReferences(output)).toEqual([]);
    });

    it("leaves a name with type arguments, and a type parameter, to the file", () => {
        const output = withFiles({
            "vendor/wrapper.ts": "export interface Wrapper<T> { value: T }\n",
            "services/pets.service.ts":
                'import { Wrapper } from "../vendor/wrapper";\n' +
                "export declare function wrap<Pet>(value: Pet): Wrapper<Pet>;\n",
        });

        expect(unboundModelReferences(output)).toEqual([]);
    });

    it("leaves aside the names in `except`", () => {
        const output = withFiles({
            "services/pets.service.ts": "export declare function get(blob: Blob): Document;\n",
        });

        expect(unboundModelReferences(output, { except: new Set(["Blob"]) })).toEqual([
            "services/pets.service.ts: Document is bound to lib.dom.d.ts",
        ]);
        expect(unboundModelReferences(output, { except: ["Blob", "Document"] })).toEqual([]);
    });

    it("fails loudly rather than silently when there is nothing to check", () => {
        expect(() => unboundModelReferences(emptyOutput())).toThrow(/no generated files/);
        expect(() =>
            unboundModelReferences(withFiles({ "models/index.ts": "export {};\n", "services/a.service.ts": IMPORTED })),
        ).toThrow(/exports nothing/);
        expect(() => unboundModelReferences(withFiles({}))).toThrow(/no generated file that imports models/);
    });
});

describe("expectModelReferencesBound", () => {
    it("passes on output that binds its models", () => {
        expect(() => expectModelReferencesBound(withFiles({ "services/pets.service.ts": IMPORTED }))).not.toThrow();
    });

    it("fails on output that does not", () => {
        const output = withFiles({ "services/pets.service.ts": UNIMPORTED });

        expect(() => expectModelReferencesBound(output)).toThrow(/not bound to the generated models/);
        expect(() => expectModelReferencesBound(output, { except: ["Document"] })).not.toThrow();
    });
});

describe("bareBuiltInTypeReferences", () => {
    it("names the built-in types a file that imports models writes without type arguments", () => {
        const output = withFiles({
            "services/pets.service.ts":
                'import { Pet } from "../models";\n' +
                "export declare function list(since: Date, tags: Array<string>): Promise<Pet>;\n",
            "resources/pets.resource.ts": "export declare function download(): ArrayBuffer;\n",
            "models/request-params.ts": "export interface UploadParams { body: Blob }\n",
            // Not a file that imports models.
            "utils/date-transformer.ts": "export declare const pattern: RegExp;\n",
        });

        // `Array` and `Promise` take type arguments, and `Pet` is not TypeScript's.
        expect([...bareBuiltInTypeReferences(output)].sort()).toEqual(["ArrayBuffer", "Blob", "Date"]);
    });
});
