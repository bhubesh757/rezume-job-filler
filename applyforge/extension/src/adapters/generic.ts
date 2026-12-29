// Fallback for any career site: JSON-LD / meta job data, label-based fields, text-based Next/Submit buttons.
import { BaseAdapter, type Marker } from "./base";

export class GenericAdapter extends BaseAdapter {
  readonly platform = "generic" as const;
  protected readonly hosts = /(?!)/;
  protected readonly markers: readonly Marker[] = [];
  /** The fallback owns every page, but never outscores a platform adapter. */
  override score(): number { return 0; }
  override detect(): boolean { return true; }
}
