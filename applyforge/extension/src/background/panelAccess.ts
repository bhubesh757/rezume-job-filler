// The toolbar click must reach action.onClicked: that is what grants activeTab for the page. With
// openPanelOnActionClick the panel opens but Chrome grants no access, and injection fails.
export function openPanelOnClick(api: typeof chrome): void {
  // The behaviour is stored by Chrome, so switch it off explicitly for installs that had it on.
  void api.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: false });
  api.action?.onClicked?.addListener((tab) => { void api.sidePanel?.open({ windowId: tab.windowId }); });
}
