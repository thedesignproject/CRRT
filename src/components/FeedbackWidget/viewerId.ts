import { createContext } from 'react'

/** The extension's stable user ID. When set, `viewerEmail` is only a label and can change without a new owner. */
export const ViewerId = createContext<string | undefined>(undefined)
