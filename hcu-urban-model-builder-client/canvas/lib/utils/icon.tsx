import Inventory from "@material-design-icons/svg/sharp/all_inbox.svg";
import Category from "@material-design-icons/svg/sharp/category.svg";
import FlowIcon from "../../icons/flow-icon.svg";
import Autorenew from "@material-design-icons/svg/sharp/autorenew.svg";
import ToggleOff from "@material-design-icons/svg/sharp/circle.svg";
import TransitionPush from "../../icons/transition_push.svg";
import PlayPause from "../../icons/play_pause.svg";
import Groups from "@material-design-icons/svg/sharp/account_tree.svg";
import Person from "@material-design-icons/svg/sharp/account_circle.svg";
import Folder from "@material-design-icons/svg/sharp/create_new_folder.svg";
// import Ghost from "@material-design-icons/svg/sharp/ghost.svg";
import Storage from "@material-design-icons/svg/sharp/dns.svg";
import ChevronRight from "@material-design-icons/svg/sharp/chevron_right.svg";
import Delete from "@material-design-icons/svg/sharp/delete_forever.svg";
import AccountTree from "@material-design-icons/svg/sharp/account_tree.svg";
import Rotate90Deg from "@material-design-icons/svg/sharp/crop_rotate.svg";
import MapIcon from "@material-design-icons/svg/sharp/map.svg";
import ListIcon from "@material-design-icons/svg/sharp/format_list_bulleted.svg";

const iconMap = {
  stock: Inventory,
  variable: Category,
  flow: FlowIcon,
  converter: Autorenew,
  state: ToggleOff,
  transition: TransitionPush,
  action: PlayPause,
  population: Groups,
  agent: Person,
  folder: Folder,
  // ghost: Ghost,
  "ogc-api-features": Storage,
  "udp-sources": Storage,
  "sub-model": AccountTree,
  "chevron-right": ChevronRight,
  close: Delete,
  rotate90deg: Rotate90Deg,
  map: MapIcon,
  list: ListIcon,
} as const;

export type IconNames = keyof typeof iconMap;

export function Icon(props: { icon: IconNames }) {
  if (!(props.icon in iconMap)) {
    throw new Error(`Icon ${props.icon} not found`);
  }
  const SelectedIcon = iconMap[props.icon];
  return <SelectedIcon fill="currentColor" />;
}
