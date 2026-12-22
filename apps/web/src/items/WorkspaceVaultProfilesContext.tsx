import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import type { CoreClient } from "@okkey/api";
import {
  createEmptyProfilePermissions,
  createFullAccessProfilePermissions,
  ensureProfilePermissions,
  profileAllowsDatetime,
  profileAllowsEntriesArchive,
  profileAllowsEntriesDelete,
  profileAllowsEntriesGet,
  profileAllowsEntriesPost,
  profileAllowsEntriesPut,
  profileAllowsFieldType,
  profileAllowsFunction,
  profileAllowsItemView,
  type MeVaultProfileEntryDto,
  type ProfileFunctionActionId,
  type ProfilePermissions,
  type ProfilePermitsContext,
  type Vault,
} from "@okkey/types";

import { webSharedVaultItemsReadOnly } from "../workspace/planEntitlements";

export type WorkspaceVaultProfilesContextValue = {
  ready: boolean;
  error: string | null;
  profilesByVaultId: ReadonlyMap<string, MeVaultProfileEntryDto>;
  refreshVaultProfiles: () => Promise<void>;
  getVaultPermissions: (vaultId: string) => ProfilePermissions | null;
  buildPermitsContext: (
    vaultId: string,
    itemCreatedByUserId?: string | null,
  ) => ProfilePermitsContext | null;
  canViewItem: (vaultId: string, categoryId: string, itemCreatedByUserId?: string | null) => boolean;
  canPostToVault: (vaultId: string) => boolean;
  canPutItem: (vaultId: string, itemCreatedByUserId?: string | null) => boolean;
  canArchiveItem: (vaultId: string, itemCreatedByUserId?: string | null) => boolean;
  canDeleteItem: (vaultId: string, itemCreatedByUserId?: string | null) => boolean;
  canUseFunction: (vaultId: string, action: ProfileFunctionActionId) => boolean;
  canViewFieldType: (vaultId: string, fieldType: string) => boolean;
  isDatetimeAllowed: (vaultId: string) => boolean;
};

const WorkspaceVaultProfilesContext = createContext<WorkspaceVaultProfilesContextValue | null>(null);

const FALLBACK_EXTENDED = createFullAccessProfilePermissions();
/** Read-only default when a shared vault is accessible but profile row is missing/stale. */
const FALLBACK_SHARED_READ = createEmptyProfilePermissions();

export function useWorkspaceVaultProfilesState(input: {
  workspaceId: string;
  core: CoreClient | null;
  vaultUnlocked: boolean;
  userId: string | null;
  vaults: readonly Vault[];
}): WorkspaceVaultProfilesContextValue {
  const { workspaceId, core, vaultUnlocked, userId, vaults } = input;
  const [profilesByVaultId, setProfilesByVaultId] = useState<Map<string, MeVaultProfileEntryDto>>(
    () => new Map(),
  );
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const personalVaultIds = useMemo(() => {
    const ids = new Set<string>();
    for (const vault of vaults) {
      if (vault.isPersonal) {
        ids.add(vault.id);
      }
    }
    return ids;
  }, [vaults]);

  const accessibleVaultIds = useMemo(() => new Set(vaults.map((vault) => vault.id)), [vaults]);
  const vaultIdsKey = useMemo(() => [...accessibleVaultIds].sort().join(","), [accessibleVaultIds]);

  const refreshVaultProfiles = useCallback(async () => {
    if (!core || !workspaceId || !vaultUnlocked) {
      setProfilesByVaultId(new Map());
      setReady(false);
      setError(null);
      return;
    }
    try {
      const response = await core.getWorkspaceMeVaultProfiles(workspaceId);
      setProfilesByVaultId(new Map(response.vaults.map((entry) => [entry.vaultId, entry])));
      setError(null);
      setReady(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "vault profiles load failed");
      // Keep fail-open (!ready) so a transient API error does not blank shared vault items.
      setReady(false);
    }
  }, [core, vaultUnlocked, workspaceId]);

  useEffect(() => {
    void refreshVaultProfiles();
  }, [refreshVaultProfiles, vaultIdsKey]);

  const getVaultPermissions = useCallback(
    (vaultId: string): ProfilePermissions | null => {
      const entry = profilesByVaultId.get(vaultId);
      if (entry) {
        return ensureProfilePermissions(entry.permissions);
      }
      if (personalVaultIds.has(vaultId)) {
        return FALLBACK_EXTENDED;
      }
      // Vault is listed for this member (membership + key) but me/vault-profiles has no row yet.
      // Client ACL is not a crypto boundary — avoid empty item lists from stale profile cache.
      if (accessibleVaultIds.has(vaultId)) {
        return FALLBACK_SHARED_READ;
      }
      return null;
    },
    [accessibleVaultIds, personalVaultIds, profilesByVaultId],
  );

  const buildPermitsContext = useCallback(
    (vaultId: string, itemCreatedByUserId?: string | null): ProfilePermitsContext | null => {
      const permissions = getVaultPermissions(vaultId);
      if (!permissions) {
        return null;
      }
      return {
        permissions,
        userId,
        itemCreatedByUserId: itemCreatedByUserId ?? null,
      };
    },
    [getVaultPermissions, userId],
  );

  const canViewItem = useCallback(
    (vaultId: string, categoryId: string, itemCreatedByUserId?: string | null) => {
      if (!ready) {
        return true;
      }
      const ctx = buildPermitsContext(vaultId, itemCreatedByUserId);
      if (!ctx) {
        return false;
      }
      return profileAllowsItemView(ctx, categoryId);
    },
    [buildPermitsContext, ready],
  );

  const sharedVaultItemsReadOnly = webSharedVaultItemsReadOnly();

  const canPostToVault = useCallback(
    (vaultId: string) => {
      if (sharedVaultItemsReadOnly && !personalVaultIds.has(vaultId)) {
        return false;
      }
      if (!ready) {
        return personalVaultIds.has(vaultId);
      }
      const ctx = buildPermitsContext(vaultId);
      if (!ctx) {
        return false;
      }
      return profileAllowsEntriesPost(ctx);
    },
    [buildPermitsContext, personalVaultIds, ready, sharedVaultItemsReadOnly],
  );

  const canPutItem = useCallback(
    (vaultId: string, itemCreatedByUserId?: string | null) => {
      if (sharedVaultItemsReadOnly && !personalVaultIds.has(vaultId)) {
        return false;
      }
      if (!ready) {
        return true;
      }
      const ctx = buildPermitsContext(vaultId, itemCreatedByUserId);
      return ctx ? profileAllowsEntriesPut(ctx) : false;
    },
    [buildPermitsContext, personalVaultIds, ready, sharedVaultItemsReadOnly],
  );

  const canArchiveItem = useCallback(
    (vaultId: string, itemCreatedByUserId?: string | null) => {
      if (sharedVaultItemsReadOnly && !personalVaultIds.has(vaultId)) {
        return false;
      }
      if (!ready) {
        return true;
      }
      const ctx = buildPermitsContext(vaultId, itemCreatedByUserId);
      return ctx ? profileAllowsEntriesArchive(ctx) : false;
    },
    [buildPermitsContext, personalVaultIds, ready, sharedVaultItemsReadOnly],
  );

  const canDeleteItem = useCallback(
    (vaultId: string, itemCreatedByUserId?: string | null) => {
      // After lapse, shared-vault items stay deletable; only create/update soft-lock.
      if (!ready) {
        return true;
      }
      const ctx = buildPermitsContext(vaultId, itemCreatedByUserId);
      return ctx ? profileAllowsEntriesDelete(ctx) : false;
    },
    [buildPermitsContext, ready],
  );

  const canUseFunction = useCallback(
    (vaultId: string, action: ProfileFunctionActionId) => {
      // After lapse, archive/favorite are ITEM_UPDATE writes and always get 402 on shared vaults.
      if (
        sharedVaultItemsReadOnly &&
        !personalVaultIds.has(vaultId) &&
        (action === "archive" || action === "favorite")
      ) {
        return false;
      }
      if (!ready) {
        return true;
      }
      const ctx = buildPermitsContext(vaultId);
      return ctx ? profileAllowsFunction(ctx, action) : false;
    },
    [buildPermitsContext, personalVaultIds, ready, sharedVaultItemsReadOnly],
  );

  const canViewFieldType = useCallback(
    (vaultId: string, fieldType: string) => {
      if (!ready) {
        return true;
      }
      const ctx = buildPermitsContext(vaultId);
      if (!ctx || !profileAllowsEntriesGet(ctx) || !profileAllowsDatetime(ctx)) {
        return false;
      }
      return profileAllowsFieldType(ctx, fieldType);
    },
    [buildPermitsContext, ready],
  );

  const isDatetimeAllowed = useCallback(
    (vaultId: string) => {
      if (!ready) {
        return true;
      }
      const ctx = buildPermitsContext(vaultId);
      return ctx ? profileAllowsDatetime(ctx) : false;
    },
    [buildPermitsContext, ready],
  );

  return useMemo(
    () => ({
      ready,
      error,
      profilesByVaultId,
      refreshVaultProfiles,
      getVaultPermissions,
      buildPermitsContext,
      canViewItem,
      canPostToVault,
      canPutItem,
      canArchiveItem,
      canDeleteItem,
      canUseFunction,
      canViewFieldType,
      isDatetimeAllowed,
    }),
    [
      ready,
      error,
      profilesByVaultId,
      refreshVaultProfiles,
      getVaultPermissions,
      buildPermitsContext,
      canViewItem,
      canPostToVault,
      canPutItem,
      canArchiveItem,
      canDeleteItem,
      canUseFunction,
      canViewFieldType,
      isDatetimeAllowed,
    ],
  );
}

export function WorkspaceVaultProfilesProvider({
  value,
  children,
}: {
  value: WorkspaceVaultProfilesContextValue;
  children: ReactNode;
}) {
  return (
    <WorkspaceVaultProfilesContext.Provider value={value}>
      {children}
    </WorkspaceVaultProfilesContext.Provider>
  );
}

export function useWorkspaceVaultProfiles(): WorkspaceVaultProfilesContextValue {
  const value = useContext(WorkspaceVaultProfilesContext);
  if (!value) {
    return {
      ready: true,
      error: null,
      profilesByVaultId: new Map(),
      refreshVaultProfiles: async () => undefined,
      getVaultPermissions: () => FALLBACK_EXTENDED,
      buildPermitsContext: (_vaultId, itemCreatedByUserId) => ({
        permissions: FALLBACK_EXTENDED,
        itemCreatedByUserId: itemCreatedByUserId ?? null,
      }),
      canViewItem: () => true,
      canPostToVault: () => true,
      canPutItem: () => true,
      canArchiveItem: () => true,
      canDeleteItem: () => true,
      canUseFunction: () => true,
      canViewFieldType: () => true,
      isDatetimeAllowed: () => true,
    };
  }
  return value;
}
