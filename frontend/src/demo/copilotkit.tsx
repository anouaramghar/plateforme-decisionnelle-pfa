// Takes the place of @copilotkit/react-core in the demo build. The Copilot needs
// a live language model behind it, so the demo neither offers nor ships it.

import type { ReactNode } from 'react'

export const CopilotKit = ({ children }: { children: ReactNode }) => <>{children}</>
export const CopilotChat = () => null
export const useConfigureSuggestions = () => {}
export const useCopilotReadable = () => {}
export const useCopilotAction = () => {}
