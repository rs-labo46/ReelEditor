import { create } from "zustand";
import { devtools } from "zustand/middleware";
import { useEditStore } from "./edit";
import type { User } from "../types/auth";

type State = {
  user: User | null;
  setUser: (user: User | null) => void;
};

const useStore = create<State>()(
  devtools(
    (set, get) => ({
      user: null,
      // User情報の変更をDevtoolsに記録する
      setUser: (user) => {
        const previous = get().user;
        // ゲストからのログインでは編集を維持し、ログアウト・利用者変更では破棄する。
        if (previous && previous.id !== user?.id)
          useEditStore.getState().resetEdit();
        set({ user }, false, "auth/setUser");
      },
    }),
    {
      name: "reeleditor-auth",
      enabled: import.meta.env.DEV && import.meta.env.MODE !== "test",
    },
  ),
);

export default useStore;
