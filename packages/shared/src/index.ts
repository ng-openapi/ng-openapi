/**
 * Public API of @ng-openapi/shared.
 *
 * Every sub-barrel exports an explicit, curated symbol list — anything not
 * re-exported here is internal to the package and free to change without
 * notice.
 */

// Spec shapes, generator config, plugin contract
export type {
    EnumNamingOptions,
    EnumValueObject,
    GeneratorConfig,
    GetMethodGenerationContext,
    IPluginGenerator,
    IPluginGeneratorClass,
    MethodGenerationContext,
    MethodGenOptions,
    NameDecoration,
    NamingOptions,
    NgOpenapiClientConfig,
    PackageConfig,
    PackageGenOptions,
    OpenApiSecurityScheme,
    Parameter,
    PathInfo,
    PluginGeneratorContext,
    RequestBody,
    SwaggerDefinition,
    SwaggerResponse,
    SwaggerSpec,
    TypeGenOptions,
    TypeMappingConfig,
    TypeSchema,
} from "./types";

// Normalized spec model (version-free view consumed by generators)
export type {
    NormalizedOperation,
    NormalizedQueryString,
    NormalizedResponseSequence,
    NormalizedSpec,
    RequestBodyKind,
    ResponseKind,
    SpecInfo,
    SpecVersion,
} from "./model";

// Spec loading and access. `inlineNestedRefs` is deliberately *not* re-exported:
// it runs inside `SwaggerParser.create` and has no consumer outside this
// package, so exporting it would freeze a parse-internal signature as public
// API. Tests import it from `../src/core`.
export { normalizeSchema, normalizeSpec, SwaggerParser } from "./core";

// Typed pipeline errors — branch on these, not on message text
export {
    ConfigLoadError,
    ConfigValidationError,
    describeOperation,
    DuplicateGeneratedNameError,
    InvalidIdentifierError,
    NgOpenApiError,
    OutputConflictError,
    SpecLoadError,
    SpecParseError,
    UnresolvedPathTemplateError,
} from "./errors";
export type { OperationRef } from "./errors";

// Emission helpers (method-body fragments shared by core + plugins)
export {
    defaultContentType,
    emitDefaultHeadersMerge,
    emitHeaders,
    emitMultipartFormData,
    emitQueryParams,
    emitDateReviver,
    emitResponseTypeOption,
    emitSequenceParser,
    emitSequenceStreamOperator,
    emitServiceDecorator,
    emitSignalAwareQueryParams,
    emitUrlConstruction,
    emitUrlEncodedFormBody,
    emitUrlExpression,
    emitJsonFile,
    emitTextFile,
    collidingNames,
    emitMissingImports,
    emittedBuiltInTypes,
    modelImportSource,
    emitDocs,
    emitObjectKey,
    emitPropertyName,
    escapeDoubleQuoted,
    escapeJsDoc,
    escapeSingleQuoted,
    escapeTemplateLiteral,
    quoteLiteral,
    joinRequestOptionEntries,
    plainParamValue,
    signalAwareParamValue,
    getStreamItemType,
    revivesDates,
    SERVER_SENT_EVENT_TYPE,
    streamsPlainEvents,
} from "./emit";
export type {
    DateReviverEmit,
    DefaultHeadersMergeOptions,
    FormBodyEmitOptions,
    HeadersEmitOptions,
    ModelImportSource,
    QueryStringEmit,
    ServiceDecoratorEmit,
    ServiceDecoratorEmitOptions,
} from "./emit";

// Utilities
export {
    camelCase,
    capitalizeFirst,
    CONTENT_TYPES,
    escapeString,
    createComponentResolvers,
    extractPaths,
    generateParseRequestTypeParams,
    getBasePathTokenName,
    clientNameIdentifier,
    effectiveClientName,
    getClientContextTokenName,
    getInterceptorsTokenName,
    getModelTypeName,
    getModelTypeNames,
    assertDistinctMemberNames,
    deriveLocalName,
    getOperationMethodName,
    RESERVED_MEMBER_NAMES,
    reservedMemberCollision,
    getBodyArgumentType,
    getQueryStringArgumentType,
    getRequestBodyType,
    getResourceClassName,
    getResponseInfoFromResponse,
    getResponseType,
    getResponseTypeFromResponse,
    getServiceClassName,
    getTypeScriptType,
    groupOperationsByController,
    hasDuplicateFunctionNames,
    inferResponseTypeFromContentType,
    isDataTypeInterface,
    isPrimitiveType,
    isPlainObject,
    isSemver,
    isUrl,
    isValidIdentifier,
    kebabCase,
    listGeneratedBarrelDirs,
    listGeneratedFileNames,
    listImportedPackageNames,
    nullableType,
    pascalCase,
    pascalCaseForEnums,
    RESOURCE_ARGUMENT_PROFILE,
    resolveArgumentNames,
    screamingSnakeCase,
    SERVICE_ARGUMENT_PROFILE,
} from "./utils";
export type {
    ArgumentNameProfile,
    ArgumentNames,
    ComponentResolution,
    ComponentResolvers,
    RenamedArgument,
    ResolveComponent,
    ResponseTypeInfo,
} from "./utils";

// Typed config-file helper (user-facing)
export { defineConfig } from "./config";

// Generated-file header comments
export {
    BASE_INTERCEPTOR_HEADER_COMMENT,
    HTTP_RESOURCE_GENERATOR_HEADER_COMMENT,
    MAIN_INDEX_GENERATOR_HEADER_COMMENT,
    PROVIDER_GENERATOR_HEADER_COMMENT,
    REQUEST_PARAMS_GENERATOR_HEADER_COMMENT,
    SERVICE_GENERATOR_HEADER_COMMENT,
    SERVICE_INDEX_GENERATOR_HEADER_COMMENT,
    TYPE_GENERATOR_HEADER_COMMENT,
    ZOD_PLUGIN_GENERATOR_HEADER_COMMENT,
    ZOD_PLUGIN_INDEX_GENERATOR_HEADER_COMMENT,
} from "./config";
