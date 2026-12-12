/**
 * The page renderer and the platform's packs, as the console's editor uses them.
 * One place, so the editor names them the same everywhere.
 */

export type {
  Box,
  CarryRequest,
  FilterValues,
  PageDataClient,
  PageViewProps,
  ViewRegistry,
  WidgetPack,
  WireData,
} from "@volvel/screens";
export {
  allAutomatic,
  automaticAt,
  changedByHand,
  fitContainers,
  movedAside,
  PageView,
  placed,
  useColumnOrder,
  viewRegistry,
} from "@volvel/screens";
export { corePack } from "@volvel/widgets-core/views";
export { labsPack } from "@volvel/widgets-labs/views";
