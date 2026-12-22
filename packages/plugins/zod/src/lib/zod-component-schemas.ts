import { camelCase, NormalizedSpec, SwaggerDefinition } from "@ng-openapi/shared";
import { isReferenceObject } from "./utils/is-reference-object";
import { resolveSchemaType } from "./utils/resolve-schema-type";
import { BuildOptions, ComponentSchema, Composition } from "./utils/types";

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
    private readonly warned = new Set<string>();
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

        this.warnOnce(`"${ref}" does not resolve to a schema. Its validator accepts any value (z.any()).`);
        return undefined;
    }

    /**
     * Whether `owner`, composed of `target`, is through it composed of itself.
     *
     * Such a cycle never moves on to another value, so a validator that follows
     * it does not terminate: a base that lists its subtypes in `oneOf`, each of
     * which extends the base with `allOf`. The reference has to be left out.
     *
     * Read off the spec, not off what is being built: a schema on the cycle may
     * already be complete, having been reached through a property before.
     *
     * An `allOf` reference is the one to leave out where a cycle has one. The
     * subtype keeps its own properties and the base still tells its subtypes
     * apart, whichever of them is built first. A reference in a union is left
     * out only on a cycle made of nothing but unions.
     */
    closesComposition(owner: string, target: string, composition: "root" | Composition): boolean {
        const unionsOnly = composition !== "allOf";
        const seen = new Set<string>();
        const pending = [target];
        while (pending.length > 0) {
            const name = pending.pop() as string;
            if (name === owner) {
                this.warnOnce(
                    `"${owner}" is composed of "${target}", which is composed of "${owner}" again. ` +
                        `The validator of "${owner}" accepts any value in place of "${target}" (z.any()).`,
                );
                return true;
            }
            if (!seen.has(name)) {
                seen.add(name);
                pending.push(...this.composedOf(this.spec.definitions[name], unionsOnly));
            }
        }
        return false;
    }

    /** The components a schema refers to for the value it describes itself. Reads what `buildObjectSchema` does. */
    private composedOf(schema: SwaggerDefinition, unionsOnly: boolean): string[] {
        if (resolveSchemaType(schema) !== "object" || (schema.allOf && unionsOnly)) {
            return [];
        }
        return (schema.allOf || schema.oneOf || schema.anyOf || []).flatMap((member) => {
            if (isReferenceObject(member)) {
                return this.resolve(member.$ref)?.name ?? [];
            }
            return this.composedOf(member, unionsOnly);
        });
    }

    private warnOnce(message: string): void {
        if (!this.warned.has(message)) {
            this.warned.add(message);
            this.onWarning?.(`Zod: ${message}`);
        }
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
            name,
            identifier: this.reserveIdentifier(`${camelCase(name)}${variant}Schema`),
            complete: false,
            untyped: false,
        };
        this.components.set(key, component);

        const expression = build({ coerce, strict, removeReadOnly: writable, owner: component, composition: "root" });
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
