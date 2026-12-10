import { defaultNetwork } from "./env";
import { getStore, prefixed, storePrefix, type Store } from "./store";

/**
 * The app's store: the shared store, namespaced by chain id and contract address (reversa:44005:0x3364…:…), so a redeploy
 * of the contract starts with clean state and two deployments never see each other's data.
 */
export const appStore: Store = prefixed(getStore, storePrefix(defaultNetwork.chain.id, defaultNetwork.reversa));
