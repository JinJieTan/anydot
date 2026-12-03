// Opt in only for builds that expose the paused web tools.
export const advancedTools = import.meta.env.VITE_ADVANCED_TOOLS === 'true'
