// Only reviewed, static GAIA functions can be named in traces. Registry entries can
// include tenant-specific tools and MCP connection IDs, even under familiar prefixes.
const builtins = {
  approval_demo: ['approval_required_calculator', 'approval_safe_context_lookup', 'approval_required_redaction_probe'],
  media: ['generate_image', 'edit_image', 'layerize_image', 'generate_video', 'get_video_models', 'generate_music'],
  subagent: [
    'team_plan', 'team_edit', 'team_read', 'team_assign', 'team_decide', 'team_send', 'team_inbox', 'team_ack',
    'team_artifact_publish', 'team_artifact_update', 'team_artifact_list', 'team_artifact_read', 'team_artifact_compare',
    'subagent_spawn', 'subagent_message', 'subagent_wait', 'subagent_inspect', 'subagent_list',
    'subagent_update', 'subagent_report', 'subagent_stop', 'subagent_close',
  ],
  workspace: [
    'workspace_run_start', 'workspace_run_finish', 'workspace_run_status', 'workspace_list_active_runs',
    'workspace_exec', 'workspace_command_status', 'workspace_command_output', 'workspace_command_cancel',
    'workspace_cd', 'workspace_get_operating_system', 'workspace_tree', 'workspace_artifacts_publish',
    'workspace_list_files', 'workspace_read_file', 'workspace_write_file', 'workspace_move_file', 'workspace_delete_file',
    'workspace_git_clone', 'workspace_git_commit', 'workspace_git_config', 'workspace_git_fetch', 'workspace_git_push',
    'workspace_gui_run_start', 'workspace_gui_click', 'workspace_gui_double_click', 'workspace_gui_drag',
    'workspace_gui_get_display_info', 'workspace_gui_get_vnc_password', 'workspace_gui_keypress', 'workspace_gui_move',
    'workspace_gui_screenshot', 'workspace_gui_scroll', 'workspace_gui_type', 'workspace_gui_wait',
  ],
  runtime: ['execute_runtime'],
  run_result: ['run_media_list', 'run_media_read', 'run_tool_result_list', 'run_tool_result_read'],
  memory: [
    'create_memory', 'update_memory', 'delete_memory', 'search_memories', 'query_memory',
    'get_adaptive_identity', 'search_self_memories', 'get_self_memory', 'propose_self_memory',
    'get_user_facts', 'store_user_fact', 'search_kb',
  ],
  recall: ['search_conversations', 'get_recent_conversations', 'get_conversation_history', 'summarize_conversations'],
  web: [
    'web_search', 'web_open', 'web_find', 'web_follow_link', 'tavily_search', 'perplexity_search',
    'get_news_by_location', 'get_trending_headlines', 'get_web_headlines', 'get_current_weather',
    'open_url', 'crawl_url', 'scrape_url', 'crawl_and_scrape_page', 'perform_google_search', 'scrape_content',
    'click_navigable_element_by_text', 'close_browser', 'generate_pdf', 'take_page_screenshot',
    'summarize_youtube_video', 'transcribe_youtube_video',
  ],
  device: [
    'connected_device_list_devices', 'connected_device_list_events', 'connected_device_invoke_action',
    'connected_device_list_event_rules', 'connected_device_create_event_rule', 'connected_device_update_event_rule',
    'connected_device_delete_event_rule', 'connected_device_start_stream', 'connected_device_stop_stream',
    'connected_device_analyze_stream', 'connected_device_capture_stream_frame', 'connected_device_get_analysis',
    'connected_device_start_recording', 'connected_device_stop_recording', 'connected_device_get_recording',
    'local_agent_init_session', 'local_agent_list_sessions', 'local_agent_get_session_status', 'local_agent_mouse_move',
    'local_agent_take_screenshot', 'local_agent_get_display_info', 'local_agent_mouse_click', 'local_agent_type_text',
    'local_agent_keypress', 'local_agent_execute_shell_command', 'local_agent_get_current_working_directory',
    'local_agent_change_directory', 'local_agent_get_directory_tree', 'local_agent_get_operating_system',
    'local_agent_list_files', 'local_agent_read_file', 'local_agent_write_file', 'local_agent_move_file', 'local_agent_delete_file',
  ],
  scheduling: [
    'create_scheduled_task', 'update_scheduled_task', 'list_scheduled_tasks', 'get_scheduled_task', 'pause_scheduled_task',
    'resume_scheduled_task', 'cancel_scheduled_task', 'delete_scheduled_task', 'list_scheduled_task_executions',
    'get_scheduled_task_execution',
  ],
  mcp: ['user_mcp_connections', 'user_mcp_list_tools', 'user_mcp_call_tool'],
  integration: [
    'list_integrations', 'remove_integration', 'set_primary_integration_account',
    'gmail_search', 'gmail_read_message', 'gmail_read_thread', 'gmail_get_attachment', 'gmail_send',
    'google_drive_search', 'google_drive_metadata', 'google_drive_read', 'google_drive_download',
    'outlook_search', 'outlook_read_message', 'outlook_read_conversation', 'outlook_get_attachment', 'outlook_send',
    'onedrive_browse', 'onedrive_search', 'onedrive_metadata', 'onedrive_read', 'onedrive_download',
    'google_calendar_calendars', 'google_calendar_events', 'google_calendar_event', 'google_calendar_availability',
    'google_calendar_create', 'google_calendar_update', 'google_calendar_cancel', 'google_calendar_respond',
    'microsoft_calendar_calendars', 'microsoft_calendar_events', 'microsoft_calendar_event', 'microsoft_calendar_availability',
    'microsoft_calendar_create', 'microsoft_calendar_update', 'microsoft_calendar_cancel', 'microsoft_calendar_respond',
    'generate_github_authorization_url', 'generate_github_app_installation_url', 'remove_github_integration',
    'list_github_integrations', 'get_repository_info', 'get_user_repo_list', 'get_app_installation_repo_list',
    'get_public_repo_list', 'get_repo_contents', 'upload_file_to_repo', 'open_pull_request', 'get_repo_pull_requests',
    'get_pull_request', 'get_pull_request_files', 'get_pull_request_file_content', 'create_pull_request_review_comment',
    'get_pinned_pull_request_review', 'create_pinned_pull_request_review_comment', 'get_repo_issues',
    'check_branch_exists', 'create_branch', 'create_user_repo', 'create_org_repo',
    'generate_spotify_authorization_url', 'remove_spotify_integration', 'list_spotify_integrations',
    'get_user_playlists', 'create_playlist', 'get_playlist_items', 'get_playback_state', 'get_available_devices',
    'transfer_playback', 'get_currently_playing_track', 'start_playback', 'pause_playback', 'skip_to_next',
    'skip_to_previous', 'set_playback_volume', 'search_tracks', 'play_track_by_uri', 'add_track_to_playlist',
    'generate_x_authorization_url', 'get_user_bookmarks', 'get_user_information', 'get_user_posts',
    'list_x_integrations', 'remove_x_integration',
  ],
};

const categories = new Map<string, string>();
for (const [category, names] of Object.entries(builtins)) {
  for (const name of names) categories.set(name, category);
}

export function builtinToolCategory(name: string): string | undefined {
  return categories.get(name);
}
