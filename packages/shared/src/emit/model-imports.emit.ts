import { Node, SourceFile, SyntaxKind, ts } from "ts-morph";
import type { TypeMappingConfig } from "../types/config.types";
import { getModelTypeNames } from "../utils/functions/class-names";

/**
 * The imports of a generated file that names its models as text.
 *
 * Services, resources and request-parameter interfaces leave their imports to
 * the language service, and it gets models wrong in two ways. It imports a
 * name only when TypeScript cannot resolve it, so a model named `Document` or
 * `Error` is left bound to the global of that name. And when the name does
 * not resolve, it imports the export of that name it ranks first — one from a
 * module the file imports from already, before any other — so a model named
 * `Subscription` or `Version` is imported from rxjs or Angular. Either way
 * the signature is typed with the wrong thing and compiles (#147).
 */

/**
 * Built-in types the generated signatures name as they stand: a `Blob`
 * download, a `Date` parameter. A model with one of these names cannot be told
 * from the built-in in a file that is only text, and importing it would retype
 * every signature that means the built-in — so it is left out, with a warning.
 *
 * A date is typed `Date` only with that `dateType` (see `getTypeScriptType`),
 * so only then is the name taken. Binary data is a `Blob` or an `ArrayBuffer`
 * whatever the config says.
 *
 * Only the ones named without type arguments. `Array<T>` or `Record<K, V>` is
 * never a model, and a global used as a value (`new FormData()`) is in the
 * file to be seen.
 */
export function emittedBuiltInTypes(dateType: TypeMappingConfig["options"]["dateType"]): ReadonlySet<string> {
    return new Set(dateType === "Date" ? ["ArrayBuffer", "Blob", "Date"] : ["ArrayBuffer", "Blob"]);
}

export interface ModelImportSource {
    /** The models, under the names they are emitted with (see `getModelTypeNames`). */
    names: ReadonlySet<string>;
    /**
     * For a service: its request-parameter interfaces, which it takes from the
     * same barrel. They are named by their operation, not by a schema.
     */
    requestParameters?: ReadonlySet<string>;
    /** The built-in types the file may name as they stand (see `emittedBuiltInTypes`). */
    builtIns: ReadonlySet<string>;
    /** The models barrel as the file sees it: `../models`, or `.` from inside the models directory. */
    moduleSpecifier: string;
}

/** What a generated file may import from the models barrel at `moduleSpecifier`, for this spec and config. */
export function modelImportSource(
    definitions: Record<string, unknown>,
    config: TypeMappingConfig,
    moduleSpecifier: string,
): ModelImportSource {
    return {
        names: getModelTypeNames(definitions, config.options.naming?.models),
        builtIns: emittedBuiltInTypes(config.options.dateType),
        moduleSpecifier,
    };
}

/**
 * Adds the imports a generated file is missing: the language service's fix,
 * then every name in `models` the file references and that fix left unbound
 * or bound to another module.
 *
 * What the file imported or declared before the fix ran is the generator's
 * own, and stays. So does a built-in the generated code uses under that name.
 * A second binding would be a duplicate identifier, or take the name away from
 * code that relies on it — so there the reference keeps its wrong type, and
 * `onWarning` is told.
 *
 * `fixMissingImports` is the language-service step, for the file that cannot
 * take ts-morph's own.
 */
export function emitMissingImports(
    sourceFile: SourceFile,
    models: ModelImportSource,
    onWarning?: (message: string) => void,
    fixMissingImports: () => void = () => sourceFile.fixMissingImports(),
): void {
    const ownImports = importedNames(sourceFile);
    fixMissingImports();

    const isRequestParameters = (name: string): boolean => models.requestParameters?.has(name) ?? false;
    const { referenced, generic } = modelReferences(
        sourceFile,
        (name) => models.names.has(name) || isRequestParameters(name),
    );
    if (referenced.length === 0) {
        return;
    }

    const isModelsModule = (moduleSpecifier: string): boolean =>
        moduleSpecifier === models.moduleSpecifier || moduleSpecifier.startsWith(`${models.moduleSpecifier}/`);
    const imported = importedNames(sourceFile);
    const declared = declaredNames(sourceFile);
    let values: Set<string> | undefined;
    const warn = (name: string, owner: string): void =>
        onWarning?.(collisionWarning(name, owner, isRequestParameters(name) ? "requestParameters" : "model"));

    const missing: string[] = [];
    const guessed = new Set<string>();
    for (const name of referenced) {
        const importedFrom = imported.get(name);
        if (importedFrom !== undefined && isModelsModule(importedFrom)) {
            continue;
        }
        const ownImport = ownImports.get(name);
        if (ownImport !== undefined) {
            warn(name, `an import (from "${ownImport}")`);
        } else if (declared.has(name)) {
            warn(name, "a declaration");
        } else if (
            models.builtIns.has(name) ||
            generic.has(name) ||
            (values ??= valueNames(sourceFile, referenced)).has(name)
        ) {
            warn(name, "a built-in");
        } else {
            // Not the generator's and not the models': the language service's guess.
            if (importedFrom !== undefined) {
                guessed.add(name);
            }
            missing.push(name);
        }
    }
    if (missing.length === 0) {
        return;
    }
    removeNamedImports(sourceFile, guessed);

    const modelsImport = sourceFile.getImportDeclaration(
        (declaration) =>
            declaration.getModuleSpecifierValue() === models.moduleSpecifier &&
            !declaration.isTypeOnly() &&
            !declaration.getNamespaceImport(),
    );
    if (modelsImport) {
        modelsImport.addNamedImports(missing);
    } else {
        sourceFile.addImportDeclaration({ namedImports: missing, moduleSpecifier: models.moduleSpecifier });
    }
}

/** How a collision warning starts, by what the name belongs to. `collidingNames` reads it back. */
const COLLISION_SUBJECTS = { model: "Generated type", requestParameters: "Request-parameter interface" } as const;
const HAS_THE_NAME_OF = " has the name of ";

/**
 * The same text for every file with the collision, so the run reports it once.
 * It names what the consumer gets: a type that is silently the wrong one, not
 * a compile error. And a way out that works: `naming.models` renames a schema's
 * type, while a request-parameter interface has its operation's name.
 */
function collisionWarning(name: string, owner: string, subject: keyof typeof COLLISION_SUBJECTS): string {
    const taken =
        `${COLLISION_SUBJECTS[subject]} "${name}"${HAS_THE_NAME_OF}${owner} the generated code uses itself, ` +
        "so it is not imported under that name: ";
    return subject === "model"
        ? `${taken}an operation that references it is typed with that instead. Renaming it in the spec, ` +
              "or decorating schema names with `naming.models`, tells the two apart."
        : `${taken}the operation that takes it is typed with that instead. Renaming the operationId gives ` +
              "the interface another name.";
}

/**
 * The names a run's warnings say were not imported. A check of the output
 * leaves those aside: they are bound to something else, and that was said.
 */
export function collidingNames(warnings: readonly string[]): Set<string> {
    const subjects = Object.values(COLLISION_SUBJECTS).join("|");
    const collision = new RegExp(`^(?:${subjects}) "([^"]+)"${HAS_THE_NAME_OF}`);
    const names = new Set<string>();
    for (const warning of warnings) {
        const name = collision.exec(warning)?.[1];
        if (name !== undefined) {
            names.add(name);
        }
    }
    return names;
}

/**
 * The importable names the file uses as a type: `referenced` without type
 * arguments, in order of first use, and `generic` with them. No model takes
 * type arguments, so the second kind is the generated code's own use of a
 * name — `Array<T>`, `Observable<T>` — and not a reference to a model.
 */
function modelReferences(
    sourceFile: SourceFile,
    isImportable: (name: string) => boolean,
): { referenced: string[]; generic: Set<string> } {
    const referenced = new Set<string>();
    const generic = new Set<string>();
    for (const reference of sourceFile.getDescendantsOfKind(SyntaxKind.TypeReference)) {
        let typeName = reference.getTypeName();
        while (Node.isQualifiedName(typeName)) {
            typeName = typeName.getLeft();
        }
        const name = typeName.getText();
        if (!isImportable(name)) {
            continue;
        }
        if (reference.getTypeArguments().length > 0) {
            generic.add(name);
        } else if (!isTypeParameter(reference, name)) {
            referenced.add(name);
        }
    }
    return { referenced: [...referenced], generic };
}

/** Whether `name` is, where `node` stands, a type parameter of an enclosing declaration. */
function isTypeParameter(node: Node, name: string): boolean {
    return node
        .getAncestors()
        .some(
            (ancestor) =>
                Node.isTypeParametered(ancestor) &&
                ancestor.getTypeParameters().some((parameter) => parameter.getName() === name),
        );
}

/** Every name an import binds in the file, with the module it comes from. */
function importedNames(sourceFile: SourceFile): Map<string, string> {
    const names = new Map<string, string>();
    for (const declaration of sourceFile.getImportDeclarations()) {
        const moduleSpecifier = declaration.getModuleSpecifierValue();
        const bound = [
            declaration.getDefaultImport()?.getText(),
            declaration.getNamespaceImport()?.getText(),
            ...declaration.getNamedImports().map(localName),
        ];
        for (const name of bound) {
            if (name !== undefined) {
                names.set(name, moduleSpecifier);
            }
        }
    }
    return names;
}

/** Takes back the named imports the language service guessed, and a declaration that was nothing else. */
function removeNamedImports(sourceFile: SourceFile, names: ReadonlySet<string>): void {
    for (const declaration of sourceFile.getImportDeclarations()) {
        const namedImports = declaration.getNamedImports();
        const guessed = namedImports.filter((specifier) => names.has(localName(specifier)));
        const isAllOfIt =
            guessed.length === namedImports.length &&
            !declaration.getDefaultImport() &&
            !declaration.getNamespaceImport();
        if (guessed.length > 0 && isAllOfIt) {
            declaration.remove();
        } else {
            guessed.forEach((specifier) => specifier.remove());
        }
    }
}

function localName(specifier: { getAliasNode(): Node | undefined; getName(): string }): string {
    return specifier.getAliasNode()?.getText() ?? specifier.getName();
}

/** Every name the file declares at its top level: its class, its interfaces. */
function declaredNames(sourceFile: SourceFile): Set<string> {
    const names = new Set<string>();
    for (const statement of sourceFile.getStatements()) {
        if (Node.isVariableStatement(statement)) {
            statement.getDeclarations().forEach((declaration) => names.add(declaration.getName()));
            continue;
        }
        const name = nameNodeOf(statement);
        if (name && ts.isIdentifier(name)) {
            names.add(name.text);
        }
    }
    return names;
}

/**
 * Which of `candidates` the file uses as a value: `new FormData()`,
 * `String(x)`, `JSON.parse(...)`. Nothing in the file binds them, so they are
 * globals — and an interface imported under the same name would shadow one
 * with a type that has no value, which fails at build time rather than
 * mistyping anything.
 */
function valueNames(sourceFile: SourceFile, candidates: readonly string[]): Set<string> {
    const wanted = new Set(candidates);
    const names = new Set<string>();
    for (const identifier of sourceFile.getDescendantsOfKind(SyntaxKind.Identifier)) {
        const name = identifier.getText();
        if (wanted.has(name) && isValueUse(identifier)) {
            names.add(name);
        }
    }
    return names;
}

function isValueUse(identifier: Node): boolean {
    const parent = identifier.getParent();
    if (!parent) {
        return false;
    }
    // A name being given, not used: a member, a property key, the right of `a.b`.
    if (nameNodeOf(parent) === identifier.compilerNode && !Node.isShorthandPropertyAssignment(parent)) {
        return false;
    }
    return !identifier.getFirstAncestor(
        (ancestor) => Node.isTypeNode(ancestor) || Node.isImportDeclaration(ancestor) || Node.isJSDoc(ancestor),
    );
}

/** The `name` child of a node that has one, whatever kind of node it is. */
function nameNodeOf(node: Node): ts.Node | undefined {
    return (node.compilerNode as { name?: ts.Node }).name;
}
