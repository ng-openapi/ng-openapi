import { join, relative } from "node:path";
import { Node, Project, ScriptTarget, SourceFile, SyntaxKind } from "ts-morph";
import { expect } from "vitest";

/**
 * Asserts that every type reference named like a generated model is bound to
 * that model, in the files that take their model imports from the language
 * service: the services, the resources and the request-parameter interfaces.
 *
 * Compilation cannot see the opposite. A model named `Document`, `Event` or
 * `Error` shares its name with a global, so a file that references it without
 * importing it type-checks cleanly against the global — the wrong type, and no
 * diagnostic (#147). Only asking the checker where each name was declared can
 * tell the two apart.
 *
 * The other files are left out because the question has no answer there. The
 * helpers under `utils/` and the providers name built-ins and Angular types
 * for themselves and never a model, and a bare `Blob` in a model file may be
 * the built-in the property means.
 *
 * `except` lists names that are left bound to something else on purpose: for
 * a run, the ones it warned about (`collidingNames`).
 */
export function expectModelReferencesBound(outputDir: string, options: { except?: Iterable<string> } = {}): void {
    expect(unboundModelReferences(outputDir, options), "model references not bound to the generated models").toEqual(
        [],
    );
}

/** What `expectModelReferencesBound` reports: a line for each file and name. */
export function unboundModelReferences(outputDir: string, options: { except?: Iterable<string> } = {}): string[] {
    const project = loadGeneratedOutput(outputDir);

    const barrel = project.getSourceFileOrThrow(join(outputDir, "models", "index.ts"));
    const modelsDir = barrel.getDirectory();
    const modelNames = new Set(barrel.getExportedDeclarations().keys());
    // Guards the guard: with no names or no files to look at, nothing below is checked.
    expect(modelNames.size, "the models barrel exports nothing").toBeGreaterThan(0);
    const importers = modelImporters(project, outputDir);
    expect(importers.length, "no generated file that imports models found").toBeGreaterThan(0);
    const except = new Set(options.except);

    const offenders = new Set<string>();
    for (const sourceFile of importers) {
        for (const { name, declarations, hasTypeArguments } of typeReferences(sourceFile)) {
            // No model takes type arguments: `Observable<T>` is not a reference to a model named Observable.
            if (!modelNames.has(name) || except.has(name) || hasTypeArguments) {
                continue;
            }
            // A type parameter that shadows a model name is the file's own.
            if (declarations.some((declaration) => Node.isTypeParameterDeclaration(declaration))) {
                continue;
            }
            if (!declarations.some((declaration) => modelsDir.isAncestorOf(declaration.getSourceFile()))) {
                const boundTo = declarations.map((declaration) => declaration.getSourceFile().getBaseName());
                offenders.add(
                    `${relative(outputDir, sourceFile.getFilePath()).replace(/\\/g, "/")}: ${name} is ` +
                        (boundTo.length > 0 ? `bound to ${[...new Set(boundTo)].join(", ")}` : "unresolved"),
                );
            }
        }
    }

    return [...offenders];
}

/**
 * The built-in types — declared by TypeScript's own lib files — that the
 * generated files which import models name without type arguments: `Blob`,
 * `Date`.
 *
 * These are the names a model cannot be imported under without retyping the
 * signatures that mean the built-in, and nothing in the file tells the two
 * apart, so the generator keeps a list of them (`emittedBuiltInTypes`). This
 * is what that list is checked against. `Array<T>` and its like are left out:
 * a name with type arguments is never a model.
 */
export function bareBuiltInTypeReferences(outputDir: string): Set<string> {
    const project = loadGeneratedOutput(outputDir);
    const program = project.getProgram().compilerObject;

    const names = new Set<string>();
    for (const sourceFile of modelImporters(project, outputDir)) {
        for (const { name, declarations, hasTypeArguments } of typeReferences(sourceFile)) {
            if (hasTypeArguments) {
                continue;
            }
            const isBuiltIn =
                declarations.length > 0 &&
                declarations.every((declaration) =>
                    program.isSourceFileDefaultLibrary(declaration.getSourceFile().compilerNode),
                );
            if (isBuiltIn) {
                names.add(name);
            }
        }
    }
    return names;
}

/** The files `emitMissingImports` writes the imports of: services, resources, request-parameter interfaces. */
function modelImporters(project: Project, outputDir: string): SourceFile[] {
    const requestParams = project.getSourceFile(join(outputDir, "models", "request-params.ts"));
    return [
        ...["services", "resources"].flatMap(
            (directory) => project.getDirectory(join(outputDir, directory))?.getSourceFiles() ?? [],
        ),
        ...(requestParams ? [requestParams] : []),
    ];
}

function loadGeneratedOutput(outputDir: string): Project {
    const project = new Project({
        compilerOptions: {
            target: ScriptTarget.ES2022,
            skipLibCheck: true,
            lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
            noEmit: true,
        },
    });
    project.addSourceFilesAtPaths(`${outputDir.replace(/\\/g, "/")}/**/*.ts`);
    expect(project.getSourceFiles().length, "no generated files found").toBeGreaterThan(0);
    return project;
}

/** Every type reference in a file: the name it starts with, and where the checker says that name is declared. */
function typeReferences(sourceFile: SourceFile): { name: string; declarations: Node[]; hasTypeArguments: boolean }[] {
    return sourceFile.getDescendantsOfKind(SyntaxKind.TypeReference).map((reference) => {
        let typeName = reference.getTypeName();
        while (Node.isQualifiedName(typeName)) {
            typeName = typeName.getLeft();
        }
        const symbol = typeName.getSymbol();
        return {
            name: typeName.getText(),
            declarations: (symbol?.getAliasedSymbol() ?? symbol)?.getDeclarations() ?? [],
            hasTypeArguments: reference.getTypeArguments().length > 0,
        };
    });
}
