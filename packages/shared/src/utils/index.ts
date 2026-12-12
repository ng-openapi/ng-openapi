// String casing
export {
    camelCase,
    capitalizeFirst,
    isValidIdentifier,
    kebabCase,
    pascalCase,
    pascalCaseForEnums,
    screamingSnakeCase,
} from "./string.utils";
// Swagger/OpenAPI → TypeScript type mapping
export { escapeString, getTypeScriptType, nullableType } from "./type.utils";
// Content-type constants
export { CONTENT_TYPES } from "./content-types.constants";
// ts-morph Project queries
export { listGeneratedBarrelDirs, listGeneratedFileNames, listImportedPackageNames } from "./project.utils";
// Helper functions (path extraction, response typing, token names, ...)
export {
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
    getServiceClassName,
    getResponseInfoFromResponse,
    getResponseType,
    getResponseTypeFromResponse,
    groupOperationsByController,
    hasDuplicateFunctionNames,
    inferResponseTypeFromContentType,
    isDataTypeInterface,
    isPrimitiveType,
    isPlainObject,
    isSemver,
    isUrl,
    RESOURCE_ARGUMENT_PROFILE,
    resolveArgumentNames,
    SERVICE_ARGUMENT_PROFILE,
} from "./functions";
export type {
    ArgumentNameProfile,
    ArgumentNames,
    ComponentResolution,
    ComponentResolvers,
    RenamedArgument,
    ResolveComponent,
    ResponseTypeInfo,
} from "./functions";
