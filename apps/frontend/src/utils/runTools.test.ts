import { describe, expect, it } from 'vitest';
import {
  allowsResolvedTool,
  assistantToolNames,
  enabledSettingToolNames,
  hasExplicitToolAllowlist,
  resolveRunToolNames,
} from './runTools';

describe('runTools', () => {
  it('collects only enabled Settings tools', () => {
    expect(enabledSettingToolNames({
      search_docs: true,
      open_url: false,
      take_screenshot: true,
    })).toEqual(['search_docs', 'take_screenshot']);
  });

  it('treats omitted assistant tools as an implicit all-tools policy', () => {
    expect(hasExplicitToolAllowlist({ tools: undefined })).toBe(false);
    expect(hasExplicitToolAllowlist({ tools: null })).toBe(false);
    expect(hasExplicitToolAllowlist({ tools: [] })).toBe(true);
    expect(assistantToolNames({ tools: undefined })).toEqual([]);
  });

  it('ignores legacy Code draft and execution names in unscoped preferences', () => {
    const saved = {
      prepare_code_task: true, gaiaCodeDelegation: true, gaiaCodeChat: true, start_code_task_automatic: true,
      ' prepare_code_task ': true, search: true,
    };
    expect(enabledSettingToolNames(saved)).toEqual(['search']);
    expect(assistantToolNames({ tools: Object.keys(saved).map(name => ({ name })) })).toEqual(['search']);
  });

  it('reads named assistant tools and ignores blanks', () => {
    expect(assistantToolNames({
      tools: [{ name: 'search_docs' }, { name: '  ' }, { name: null }, null],
    })).toEqual(['search_docs']);
  });

  it('uses assistant tools when an assistant is selected, even if Settings has others', () => {
    expect(resolveRunToolNames(
      { tools: [{ name: 'search_docs' }] },
      { search_docs: false, open_url: true },
    )).toEqual(['search_docs']);
  });

  it('sends no tools when the selected assistant has an empty allowlist', () => {
    expect(resolveRunToolNames({ tools: [] }, { open_url: true })).toEqual([]);
  });

  it('omits the run override when the selected assistant has no stored allowlist', () => {
    expect(resolveRunToolNames({ tools: undefined }, { open_url: true })).toBeUndefined();
    expect(resolveRunToolNames({ tools: null }, { open_url: true })).toBeUndefined();
  });

  it('omits the run override while a selected assistant is still loading', () => {
    expect(resolveRunToolNames(null, { open_url: true }, 'assistant-1')).toBeUndefined();
  });

  it('falls back to Settings tools only when no assistant is selected', () => {
    expect(resolveRunToolNames(null, { open_url: true, search_docs: false })).toEqual(['open_url']);
  });

  it('allows every tool when the resolved list is omitted', () => {
    expect(allowsResolvedTool(undefined, 'edit_image')).toBe(true);
    expect(allowsResolvedTool([], 'edit_image')).toBe(false);
    expect(allowsResolvedTool(['edit_image'], 'edit_image')).toBe(true);
  });
});
