import { createContext, type RefObject } from "react";
import type { Profile } from "@tapebell/contracts";
import type { ScriptDetail } from "./pine/types";

// Owned by one App mount. Neither the profile store nor the sync API sees drafts.
export interface SessionDrafts {
  settings?: {
    fields: Partial<Profile>;
    list?: string;
    capital?: string;
  };
  studio?: {
    detail: ScriptDetail | null;
    templateId: string;
    name: string;
    description: string;
    source: string;
    inputsJson: string;
    symbol: string;
    interval: string;
    dirty: boolean;
  };
}

export const DraftContext = createContext<RefObject<SessionDrafts> | null>(null);
