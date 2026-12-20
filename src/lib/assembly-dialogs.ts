import type { AssemblyQuote } from "@/lib/assembly.shared";

export type PendingLeaveAction = { type: "reset" } | { type: "load"; quote: AssemblyQuote };

export interface DeleteDialogState {
  selectedQuote: AssemblyQuote | null;
  isDeleting: boolean;
}

export interface ArchiveDialogState {
  selectedQuote: AssemblyQuote | null;
  isArchiving: boolean;
}

export interface RestoreDialogState {
  selectedQuote: AssemblyQuote | null;
  isRestoring: boolean;
}

export interface UnsavedChangesDialogState {
  pendingAction: PendingLeaveAction | null;
}

export function createInitialDeleteDialogState(): DeleteDialogState {
  return { selectedQuote: null, isDeleting: false };
}

export function openDeleteDialogState(
  state: DeleteDialogState,
  quote: AssemblyQuote,
): DeleteDialogState {
  if (state.isDeleting) return state;
  return { selectedQuote: quote, isDeleting: false };
}

export function cancelDeleteDialogState(state: DeleteDialogState): DeleteDialogState {
  if (state.isDeleting) return state;
  return { selectedQuote: null, isDeleting: false };
}

export function startDeleteDialogRequest(state: DeleteDialogState): {
  nextState: DeleteDialogState;
  quoteIdToDelete: string | null;
} {
  if (!state.selectedQuote || state.isDeleting) {
    return { nextState: state, quoteIdToDelete: null };
  }
  return {
    nextState: { selectedQuote: state.selectedQuote, isDeleting: true },
    quoteIdToDelete: state.selectedQuote.id,
  };
}

export function finishDeleteDialogSuccess(): DeleteDialogState {
  return { selectedQuote: null, isDeleting: false };
}

export function finishDeleteDialogError(state: DeleteDialogState): DeleteDialogState {
  return { selectedQuote: state.selectedQuote, isDeleting: false };
}

export function createInitialArchiveDialogState(): ArchiveDialogState {
  return { selectedQuote: null, isArchiving: false };
}

export function openArchiveDialogState(
  state: ArchiveDialogState,
  quote: AssemblyQuote,
): ArchiveDialogState {
  if (state.isArchiving) return state;
  return { selectedQuote: quote, isArchiving: false };
}

export function cancelArchiveDialogState(state: ArchiveDialogState): ArchiveDialogState {
  if (state.isArchiving) return state;
  return { selectedQuote: null, isArchiving: false };
}

export function startArchiveDialogRequest(state: ArchiveDialogState): {
  nextState: ArchiveDialogState;
  quoteIdToArchive: string | null;
} {
  if (!state.selectedQuote || state.isArchiving) {
    return { nextState: state, quoteIdToArchive: null };
  }
  return {
    nextState: { selectedQuote: state.selectedQuote, isArchiving: true },
    quoteIdToArchive: state.selectedQuote.id,
  };
}

export function finishArchiveDialogSuccess(): ArchiveDialogState {
  return { selectedQuote: null, isArchiving: false };
}

export function finishArchiveDialogError(state: ArchiveDialogState): ArchiveDialogState {
  return { selectedQuote: state.selectedQuote, isArchiving: false };
}

export function createInitialRestoreDialogState(): RestoreDialogState {
  return { selectedQuote: null, isRestoring: false };
}

export function openRestoreDialogState(
  state: RestoreDialogState,
  quote: AssemblyQuote,
): RestoreDialogState {
  if (state.isRestoring) return state;
  return { selectedQuote: quote, isRestoring: false };
}

export function cancelRestoreDialogState(state: RestoreDialogState): RestoreDialogState {
  if (state.isRestoring) return state;
  return { selectedQuote: null, isRestoring: false };
}

export function startRestoreDialogRequest(state: RestoreDialogState): {
  nextState: RestoreDialogState;
  quoteIdToRestore: string | null;
} {
  if (!state.selectedQuote || state.isRestoring) {
    return { nextState: state, quoteIdToRestore: null };
  }
  return {
    nextState: { selectedQuote: state.selectedQuote, isRestoring: true },
    quoteIdToRestore: state.selectedQuote.id,
  };
}

export function finishRestoreDialogSuccess(): RestoreDialogState {
  return { selectedQuote: null, isRestoring: false };
}

export function finishRestoreDialogError(state: RestoreDialogState): RestoreDialogState {
  return { selectedQuote: state.selectedQuote, isRestoring: false };
}

export function shouldClearEditorAfterQuoteDelete(
  currentDraftId: string | undefined,
  deletedQuoteId: string,
): boolean {
  return Boolean(currentDraftId && currentDraftId === deletedQuoteId);
}

export function requestLeaveWithUnsavedCheck(
  dirty: boolean,
  action: PendingLeaveAction,
  hasActiveBlockingDialog: boolean,
): {
  executeImmediately: PendingLeaveAction | null;
  pendingAction: PendingLeaveAction | null;
} {
  if (hasActiveBlockingDialog) {
    return { executeImmediately: null, pendingAction: null };
  }
  if (!dirty) {
    return { executeImmediately: action, pendingAction: null };
  }
  return { executeImmediately: null, pendingAction: action };
}

export function consumePendingLeaveAction(state: UnsavedChangesDialogState): {
  nextState: UnsavedChangesDialogState;
  actionToExecute: PendingLeaveAction | null;
} {
  if (!state.pendingAction) {
    return { nextState: state, actionToExecute: null };
  }
  return {
    nextState: { pendingAction: null },
    actionToExecute: state.pendingAction,
  };
}
