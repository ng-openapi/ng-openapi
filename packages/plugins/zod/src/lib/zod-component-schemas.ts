import { camelCase, NormalizedSpec, SwaggerDefinition } from "@ng-openapi/shared";
import { isReferenceObject } from "./utils/is-reference-object";
import { BuildOptions, ComponentSchema } from "./utils/types";

/** A schema a `$ref` leads to, with the component name it was found under. */
export interface ResolvedComponent {
    name: string;
    schema: SwaggerDefinition;
}

/**
 * The component schemas one run emits: each is a named const that is built once
 * and referred to by identifier.
 *
 * Inlining them instead never finished on a schema that references itself, and
 * repeated a shared schema at every use (#149).
 */
export class ZodComponentSchemas {
    private readonly components = new Map<string, ComponentSchema>();
    private readonly identifiers = new Set<string>();
    private readonly warnedRefs = new Set<string>();
    private withReadOnly?: ReadonlySet<string>;

    /**
     * In the order they were completed. A schema completes after everything it
     * refers to eagerly, so each const is declared before it is evaluated.
     */
    readonly statements: string[] = [];

    constructor(
        private readonly spec: NormalizedSpec,
        private readonly onWarning?: (message: string) => void,
    ) {}

    /**
     * Follows a `$ref` through components that are only a `$ref` themselves.
     * Undefined, with a warning, when it leads nowhere or back to itself.
     */
    resolve(ref: string): ResolvedComponent | undefined {
        const seen = new Set<string>();
        let current = ref;
        while (!seen.has(current)) {
            seen.add(current);
            const schema: SwaggerDefinition | { $ref: string } | undefined = this.spec.resolveReference(current);
            if (!schema) {
                break;
            }
            if (!isReferenceObject(schema)) {
                return { name: componentName(current), schema };
            }
            current = schema.$ref;
        }

        if (!this.warnedRefs.has(ref)) {
            this.warnedRefs.add(ref);
            this.onWarning?.(`Zod: "${ref}" does not resolve to a schema. Its validator accepts any value (z.any()).`);
        }
        return undefined;
    }

    /**
     * The const for a component under the given options, which `build` emits the
     * first time it is asked for. While it is being built the result is not
     * `complete`: the caller is then inside the schema it refers to.
     */
    get(
        name: string,
        { coerce = false, strict = false, removeReadOnly = false }: BuildOptions,
        build: (options: BuildOptions) => string,
    ): ComponentSchema {
        const writable = removeReadOnly && this.reachesReadOnly(name);
        const variant = `${coerce ? "Coerced" : ""}${strict ? "Strict" : ""}${writable ? "Writable" : ""}`;
        const key = JSON.stringify([name, variant]);

        const existing = this.components.get(key);
        if (existing) {
            return existing;
        }

        const component: ComponentSchema = {
            identifier: this.reserveIdentifier(`${camelCase(name)}${variant}Schema`),
            complete: false,
            untyped: false,
        };
        this.components.set(key, component);

        const expression = build({ coerce, strict, removeReadOnly: writable, owner: component });
        const annotation = component.untyped ? ": z.ZodType<any>" : "";
        this.statements.push(`export const ${component.identifier}${annotation} = ${expression};`);
        component.complete = true;
        return component;
    }

    /** Distinct component names can share a camelCase form (`foo-bar`, `FooBar`). */
    private reserveIdentifier(base: string): string {
        let identifier = base;
        for (let i = 2; this.identifiers.has(identifier); i++) {
            identifier = `${base}${i}`;
        }
        this.identifiers.add(identifier);
        return identifier;
    }

    /**
     * Whether stripping read-only properties can change this component. Without
     * the check a component used in a body and in a response is emitted twice,
     * word for word, in every spec that has no read-only properties.
     */
    private reachesReadOnly(name: string): boolean {
        this.withReadOnly ??= this.collectWithReadOnly();
        return this.withReadOnly.has(name);
    }

    private collectWithReadOnly(): ReadonlySet<string> {
        const referrers = new Map<string, string[]>();
        const pending: string[] = [];

        for (const [name, definition] of Object.entries(this.spec.definitions)) {
            // Every key is walked, not only those that hold schemas: reading too
            // much costs at most a duplicate const, reading too little would
            // keep a read-only property in a body validator.
            const nodes: unknown[] = [definition];
            while (nodes.length > 0) {
                const node = nodes.pop();
                if (typeof node !== "object" || node === null) {
                    continue;
                }
                const { readOnly, $ref } = node as { readOnly?: unknown; $ref?: unknown };
                if (readOnly) {
                    pending.push(name);
                }
                if (typeof $ref === "string") {
                    const target = componentName($ref);
                    const names = referrers.get(target);
                    if (names) {
                        names.push(name);
                    } else {
                        referrers.set(target, [name]);
                    }
                }
                nodes.push(...Object.values(node));
            }
        }

        const found = new Set<string>();
        while (pending.length > 0) {
            const name = pending.pop() as string;
            if (!found.has(name)) {
                found.add(name);
                pending.push(...(referrers.get(name) ?? []));
            }
        }
        return found;
    }
}

/** The last segment of the pointer: what `NormalizedSpec.resolveReference` looks a schema up by. */
function componentName(ref: string): string {
    return ref.slice(ref.lastIndexOf("/") + 1);
}
