import type { SettingsTab } from '../../store/types';
import { dialogTabPanelId, type DialogTab } from '../DialogTabs';

export interface FoundSetting {
  element: HTMLElement;
  tab: SettingsTab;
  label: string;
  /** Where it is, such as "Appearance · Sidebar". */
  place: string;
}

const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** What a setting shows, without the settings inside it: those are found on their own. */
function textOf(node: Node): string {
  if (node instanceof Text) return node.data;
  return [...node.childNodes]
    .filter((child) => !(child instanceof HTMLElement && child.dataset.setting))
    .map(textOf)
    .join(' ');
}

/** The page of a tab, if it is mounted. */
export const settingsPage = (tab: DialogTab<SettingsTab>) =>
  document.getElementById(dialogTabPanelId('settings', tab.id));

/**
 * The settings in which every typed word starts a word, those with a matching label first.
 *
 * They are read from the page, not from a list that could go out of date: each element marked
 * `data-setting` (the shared rows mark themselves) is one, found by all it shows, its
 * `data-setting-keywords`, its section with what that says about itself, and its tab. A setting that
 * a condition hides is not on the page, so it is not found either. All tabs must be mounted when
 * this runs, hidden or not.
 */
export function findSettings(tabs: DialogTab<SettingsTab>[], query: string): FoundSetting[] {
  // Without a plural s, so "shortcuts" also finds "shortcut".
  const typed = wordsOf(query).map((word) => word.replace(/(..)s$/, '$1'));
  if (typed.length === 0) return [];
  const says = (text: string) => {
    const words = wordsOf(text);
    return typed.every((start) => words.some((word) => word.startsWith(start)));
  };
  const byLabel: FoundSetting[] = [];
  const byText: FoundSetting[] = [];
  for (const tab of tabs) {
    const settings = settingsPage(tab)?.querySelectorAll<HTMLElement>('[data-setting]');
    for (const element of settings ?? []) {
      const { setting: label = '', settingKeywords = '' } = element.dataset;
      const around = element.closest<HTMLElement>('[data-settings-section]');
      const section = around?.dataset.settingsSection ?? '';
      const about = around?.querySelector(':scope > .settings-note')?.textContent ?? '';
      const place =
        section && ![label, tab.label].includes(section) ? `${tab.label} · ${section}` : tab.label;
      const found = { element, tab: tab.id, label, place };
      if (says(label)) byLabel.push(found);
      else if (
        says(`${label} ${textOf(element)} ${settingKeywords} ${section} ${about} ${tab.label}`)
      )
        byText.push(found);
    }
  }
  return [...byLabel, ...byText];
}
