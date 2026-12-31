export const hasWebgl = () => { try { return !!document.createElement('canvas').getContext('webgl2') } catch { return false } }
