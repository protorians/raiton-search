import SearchCommand from "../commands/definitions.ts"

/**
 * Fallback registry used by the standalone `raiton-search` binary in packaged
 * builds where the command directory cannot be scanned.
 */
export const SearchCommandsRegistry = [SearchCommand]
export default SearchCommandsRegistry
