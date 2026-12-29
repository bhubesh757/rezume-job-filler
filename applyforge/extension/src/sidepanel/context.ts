import { createContext, useContext } from "react";
import type { AppStore } from "./store";

export const StoreContext = createContext<AppStore | null>(null);
export function useAppStore(): AppStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error("StoreContext missing");
  return store;
}
