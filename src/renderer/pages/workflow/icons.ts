import { FileSearch, FolderSearch, List, Radar, Send, SquareTerminal, type LucideIcon } from 'lucide-react'
import type { StepKind } from '../../../shared/workflow/types'

/** One icon per kind of step, next to its name: the kind is always said in words too. */
export const STEP_ICONS: Record<StepKind, LucideIcon> = {
  'input-list': List,
  'find-files': FileSearch,
  'find-folders': FolderSearch,
  command: SquareTerminal,
  'thor-scan': Radar,
  'publish-reports': Send
}
