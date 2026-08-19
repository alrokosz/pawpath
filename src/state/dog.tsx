import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { DOGS, type BreedId, type DogProfile } from "../lib/dog";

interface DogCtx {
  dog: DogProfile;
  setBreed: (id: BreedId) => void;
}

const Ctx = createContext<DogCtx | null>(null);
const KEY = "pawpath:breed";

export function DogProvider({ children }: { children: ReactNode }) {
  const [breed, setBreedState] = useState<BreedId>(() => {
    const saved = typeof localStorage === "undefined" ? null : (localStorage.getItem(KEY) as BreedId | null);
    return saved && saved in DOGS ? saved : "lab";
  });
  const setBreed = (id: BreedId) => {
    localStorage.setItem(KEY, id);
    setBreedState(id);
  };
  const value = useMemo(() => ({ dog: DOGS[breed], setBreed }), [breed]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDog() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useDog outside DogProvider");
  return v;
}
