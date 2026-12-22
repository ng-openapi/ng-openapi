export interface ZodPluginOptions {
    strict?:
        | boolean
        | {
              param?: boolean;
              query?: boolean;
              header?: boolean;
              body?: boolean;
              response?: boolean;
          };
    coerce?:
        | boolean
        | {
              param?: boolean;
              query?: boolean;
              header?: boolean;
              body?: boolean;
              response?: boolean;
          };
    generate?: {
        param?: boolean;
        query?: boolean;
        header?: boolean;
        body?: boolean;
        response?: boolean;
    };
    dateTime?: {
        offset?: boolean;
        local?: boolean;
        precision?: number;
    };
    time?: {
        precision?: -1 | 0 | 1 | 2 | 3;
    };
}

export interface BuildOptions {
    required?: boolean;
    coerce?: boolean;
    strict?: boolean;
    removeReadOnly?: boolean;
    /** The component being built; unset for a schema written directly into an operation's validator. */
    owner?: ComponentSchema;
    /** The nearest enclosing object property. `recursive` is set when it has to be emitted as a getter. */
    property?: { recursive: boolean };
}

/** The const a component schema is emitted as. */
export interface ComponentSchema {
    readonly identifier: string;
    /** False while the schema is still being built, that is, for a reference from inside it. */
    complete: boolean;
    /** Set when TypeScript cannot infer the type of the const. */
    untyped: boolean;
}
