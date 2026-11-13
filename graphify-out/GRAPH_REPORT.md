# Graph Report - Tool MYBAE AUTO  (2026-11-10)

## Corpus Check
- 25 files · ~71,746 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 10 file(s) not represented in the graph (top: (none) 3, .zst 2, .spec 1)

## Summary
- 615 nodes · 1280 edges · 48 communities (24 shown, 24 thin omitted)
- Extraction: 98% EXTRACTED · 2% INFERRED · 0% AMBIGUOUS · INFERRED: 28 edges (avg confidence: 0.87)
- Token cost: 5,200 input · 2,100 output

## Community Hubs (Navigation)
- Supabase & Multi-Branch Data Storage
- MyPT Contract Diagnostic Analyzer
- Flask API Job Control & Status
- FPT Inside Automated Excel Import
- Google Sheet Bypass CSV & Webhook
- Multi-Account Identity Management
- Cron & Full-Flow Scheduler
- MyPT Login & OTP Submission API
- Core Diagnostic & Automation Architecture
- Hourly Auto-Bypass Audit Scheduler
- FPT Inside Auto Note & TOTP Driver
- SPA Hierarchical Sidebar & Tab Navigation
- Bypass & User Configuration API
- Zstandard Compressed History Store
- 360 Quality Maintenance Behavior Scoring
- Frontend Bypass Audit Controller
- FPT Inside Note Compaction Engine
- FPT Inside Frame & Tab Navigation
- Render Cloud Deployment Configuration
- Post-Service Analytics & 24h History
- Frontend Contract Filter & SSE Stream
- Frontend Supabase Table Management
- MyPT OTP Transition Diagnostic Screenshot
- Frontend Auto Note & QR TOTP UI
- Frontend Login & Manual OTP UI
- Auto Note Job Execution & Deduplication
- Frontend Account Selector UI
- Frontend Run & Note History UI
- Frontend Automated Schedule UI
- FPT Mail IMAP OTP Reader
- Frontend Inside Auto Import UI
- Frontend Branch Creation UI
- Team Captain Mapping UI
- Selenium Driver Shutdown & Logout
- Real-Time Analysis SSE Stream
- Frontend Employee Filter Loader
- Frontend 360 Quality Detail Modal
- Browser Cookie & Session Persistence
- React Input Value Dispatcher
- TOTP QR Code Secret Decoder
- Auto Note State Snapshot
- TOTP Secret Config Persistence
- Frontend Post-Service Analytics Loader
- Cloudflare Tunnel URL Checker
- Captain Mapping Modal Controller
- Google Apps Script Webhook Modal
- Login & Account Config Modal

## God Nodes (most connected - your core abstractions)
1. `analyze_contract()` - 27 edges
2. `load_user_config()` - 20 edges
3. `run_auto_import()` - 19 edges
4. `check_single_contract_power()` - 18 edges
5. `get_bt_table_name()` - 16 edges
6. `is_sg01_branch()` - 15 edges
7. `load_accounts()` - 13 edges
8. `_js_click()` - 13 edges
9. `fetch_all_records()` - 13 edges
10. `_click_mui_tab()` - 12 edges

## Surprising Connections (you probably didn't know these)
- `run_job()` --calls--> `run_auto_note()`  [EXTRACTED]
  app.py → modules/inside_fpt.py
- `load_user_config()` --calls--> `get_active_account()`  [EXTRACTED]
  app.py → modules/account_manager.py
- `api_team_captains_save()` --calls--> `save_captains()`  [EXTRACTED]
  app.py → modules/captain_manager.py
- `api_team_captains_import()` --calls--> `import_from_dataframe()`  [EXTRACTED]
  app.py → modules/captain_manager.py
- `api_team_captains_template()` --calls--> `generate_template_excel()`  [EXTRACTED]
  app.py → modules/captain_manager.py

## Import Cycles
- 2-file cycle: `modules/branch_manager.py -> modules/supabase_db.py -> modules/branch_manager.py`

## Hyperedges (group relationships)
- **Deep Diagnostic Metrics & FPT Inside Auto Note Pipeline** — huong_dan_su_dung_rx_power_evaluation, huong_dan_su_dung_disconnections_cross_check, huong_dan_su_dung_tap_point_cross_check, huong_dan_su_dung_client_analysis, huong_dan_su_dung_auto_note_optimization [EXTRACTED 1.00]
- **End-to-End Automated Maintenance Analysis Workflow** — huong_dan_su_dung_tool_mybae_auto, huong_dan_su_dung_supabase_postgrest, huong_dan_su_dung_mypt_portal, huong_dan_su_dung_fpt_inside, huong_dan_su_dung_2fa_totp_imap_auth [EXTRACTED 1.00]
- **MỸ BẢO Email OTP Login Submission UI Elements** — mypt_otp_screen_not_found_my_bao_login_screen, mypt_otp_screen_not_found_email_login_input, mypt_otp_screen_not_found_sending_button_state, mypt_otp_screen_not_found_otp_transition_timeout [EXTRACTED 1.00]

## Communities (48 total, 24 thin omitted)

### Community 0 - "Supabase & Multi-Branch Data Storage"
Cohesion: 0.05
Nodes (46): api_branches(), api_supabase_import(), api_supabase_tables_summary(), _import_ton_bao_tri_file(), _read_inside_export(), on_file(), add_branch(), delete_branch() (+38 more)

### Community 1 - "MyPT Contract Diagnostic Analyzer"
Cohesion: 0.08
Nodes (36): analyze_contract(), _check_and_handle_reboot_popup(), _check_client_weak_wifi(), _click_mui_tab(), _click_sub_tab(), _count_tab_devices(), _cross_check_disconnections(), _cross_check_disconnections_compact() (+28 more)

### Community 2 - "Flask API Job Control & Status"
Cohesion: 0.09
Nodes (35): api_auto_import_cancel(), api_auto_note_cancel(), api_auto_note_status(), api_bypass_auto_run_now(), api_bypass_auto_status(), api_bypass_cancel(), api_bypass_data(), api_bypass_export_excel() (+27 more)

### Community 3 - "FPT Inside Automated Excel Import"
Cohesion: 0.09
Nodes (24): api_auto_import_start(), on_file(), run_job(), _accept_alerts(), cancel(), _Cancelled, _check_cancel(), _click() (+16 more)

### Community 4 - "Google Sheet Bypass CSV & Webhook"
Cohesion: 0.11
Nodes (10): fetch_bypass_data(), test_webhook_connection(), export_excel(), generate_template_excel(), get_captains(), import_from_dataframe(), load_data(), _normalize_branch_key() (+2 more)

### Community 5 - "Multi-Account Identity Management"
Cohesion: 0.15
Nodes (13): api_delete_account(), api_get_accounts(), api_save_account(), api_set_active_account(), api_user_config(), delete_account(), get_account_by_id(), get_active_account() (+5 more)

### Community 6 - "Cron & Full-Flow Scheduler"
Cohesion: 0.17
Nodes (16): api_schedules(), api_schedules_run_now(), enqueue(), get_state(), load_schedules(), _log(), _reset_steps(), run_pipeline() (+8 more)

### Community 7 - "MyPT Login & OTP Submission API"
Cohesion: 0.13
Nodes (11): api_login(), do_login(), step_cb(), api_login_reset(), api_login_submit_otp(), _sched_ensure_login(), check_active_session(), _enter_otp_and_finish() (+3 more)

### Community 9 - "Core Diagnostic & Automation Architecture"
Cohesion: 0.12
Nodes (10): Cloudflare Tunnel (cloudflared.exe), FPT Inside Portal (inside.fpt.net), MyPT Technical Management Portal (management.mypt.vn), Supabase PostgREST Cloud Database, Tool MYBAE AUTO (Hệ Thống Phân Tích Chất Lượng Bảo Trì Sài Gòn 01), Python Package Dependencies (requirements.txt), Flask Web Framework (flask>=3.0.0), Excel & Data Processing Libraries (pandas>=2.0.0, openpyxl>=3.1.0) (+2 more)

### Community 11 - "FPT Inside Auto Note & TOTP Driver"
Cohesion: 0.14
Nodes (10): add_note_to_contract(), cancel_auto_note(), close_inside_driver(), _get_inside_driver(), get_totp_code(), _is_driver_alive(), _log(), login_inside_fpt() (+2 more)

### Community 12 - "SPA Hierarchical Sidebar & Tab Navigation"
Cohesion: 0.13
Nodes (12): Tab Phân Tích Hợp Đồng (#analysis-tab), Tab Thống Kê Xử Lý Sau Phục Vụ (#analytics-tab), App Sidebar Navigation (#appSidebar), Tab Auto Note Tồn Bảo Trì (#autonote-tab), Tab 360 Quality / Phân Tích Hành Vi Bảo Trì (#behavior-tab), Tab Hậu Kiểm Bypass Google Sheet (#bypass-tab), templates/index.html (Main SPA UI Template), Tab Toàn Trình Tự Động (#flow-tab) (+4 more)

### Community 13 - "Bypass & User Configuration API"
Cohesion: 0.18
Nodes (13): api_auto_import_status(), api_bypass_auto_toggle(), api_bypass_check_single(), api_bypass_config(), api_bypass_sync_sheet(), load_user_config(), save_user_config(), _sched_job_state() (+5 more)

### Community 14 - "Zstandard Compressed History Store"
Cohesion: 0.23
Nodes (7): clear_note_history(), load_note_history(), save_note_history_run(), load_json(), remove(), save_json(), _zst_path()

### Community 15 - "360 Quality Maintenance Behavior Scoring"
Cohesion: 0.18
Nodes (7): api_maintenance_behavior(), _count_bad_clients(), _evaluate_360(), _extract_rx(), _grade_from_score(), _parse_float(), _snapshot()

### Community 17 - "FPT Inside Note Compaction Engine"
Cohesion: 0.20
Nodes (5): _build_note_content(), _build_note_contents(), _compact_client_for_note(), _compact_rot_mang_for_note(), _compact_tap_diem_for_note()

### Community 18 - "FPT Inside Frame & Tab Navigation"
Cohesion: 0.22
Nodes (5): navigate_to_bao_tri(), _safe_click(), _switch_to_content_frame(), _switch_to_maintenance_frame(), _switch_to_menu_frame()

### Community 19 - "Render Cloud Deployment Configuration"
Cohesion: 0.20
Nodes (9): key, value, services, env, envVars, name, plan, region (+1 more)

### Community 20 - "Post-Service Analytics & 24h History"
Cohesion: 0.22
Nodes (7): api_analytics(), run_job(), make_step_cb(), api_get_history(), get_analyzed_contracts_24h(), load_history(), save_history_run()

### Community 21 - "Frontend Contract Filter & SSE Stream"
Cohesion: 0.28
Nodes (7): Modal Chọn Chế Độ Phân Tích Chuyên Sâu (#analysisModeModal), /api/filter & /api/cancel & /api/progress (SSE), Modal Xác Nhận Auto Note Sau Phân Tích (#autoNoteModal), doFilter(), executeFilterWithMode(), showAutoNoteModal(), startSSE()

### Community 23 - "MyPT OTP Transition Diagnostic Screenshot"
Cohesion: 0.40
Nodes (5): Email Login Input (Đăng nhập bằng email - phuongnam.phongnh5@fpt.net), FPT Telecom Logo & Branding, MỸ BẢO Login Screen (Stuck on Submitting), Disabled Loading Submit Button (Đang gửi), SSO Login Button (Đăng nhập bằng SSO)

### Community 25 - "Frontend Login & Manual OTP UI"
Cohesion: 0.33
Nodes (3): /api/login (+ /reset, /submit_otp, /api/login_status), Modal Nhập Mã OTP MyPT Thủ Công (#manualOtpModal), pollLoginStatus()

### Community 26 - "Auto Note Job Execution & Deduplication"
Cohesion: 0.40
Nodes (3): api_auto_note_start(), run_job(), get_successful_noted_contracts_24h()

### Community 32 - "Frontend Branch Creation UI"
Cohesion: 0.50
Nodes (3): /api/branches, Modal Đặt Tên Chi Nhánh Mới (#newBranchModal), saveNewBranch()

### Community 37 - "Frontend 360 Quality Detail Modal"
Cohesion: 0.67
Nodes (3): /api/maintenance-behavior, Modal 360 Quality Chi Tiết Đối Chiếu (#bhvDetailModal), loadBehaviorAnalysis()

## Knowledge Gaps
- **26 isolated node(s):** `Supabase PostgREST Cloud Database`, `Cloudflare Tunnel (cloudflared.exe)`, `Excel & Data Processing Libraries (pandas>=2.0.0, openpyxl>=3.1.0)`, `templates/index.html (Main SPA UI Template)`, `Tab Phân Tích Hợp Đồng (#analysis-tab)` (+21 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 269 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **24 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `AutoBypassScheduler` connect `Hourly Auto-Bypass Audit Scheduler` to `MyPT Contract Diagnostic Analyzer`?**
  _High betweenness centrality (0.020) - this node is a cross-community bridge._
- **What connects `Supabase PostgREST Cloud Database`, `Cloudflare Tunnel (cloudflared.exe)`, `Excel & Data Processing Libraries (pandas>=2.0.0, openpyxl>=3.1.0)` to the rest of the system?**
  _26 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Supabase & Multi-Branch Data Storage` be split into smaller, more focused modules?**
  _Cohesion score 0.051055867415129644 - nodes in this community are weakly interconnected._
- **Why does `analyze_contract()` connect `MyPT Contract Diagnostic Analyzer` to `Flask API Job Control & Status`, `Post-Service Analytics & 24h History`?**
  _High betweenness centrality (0.018) - this node is a cross-community bridge._
- **Should `MyPT Contract Diagnostic Analyzer` be split into smaller, more focused modules?**
  _Cohesion score 0.07594381035996488 - nodes in this community are weakly interconnected._
- **Why does `fetch_bypass_data()` connect `Google Sheet Bypass CSV & Webhook` to `MyPT Contract Diagnostic Analyzer`, `Flask API Job Control & Status`, `Hourly Auto-Bypass Audit Scheduler`?**
  _High betweenness centrality (0.012) - this node is a cross-community bridge._
- **Should `Flask API Job Control & Status` be split into smaller, more focused modules?**
  _Cohesion score 0.08562367864693446 - nodes in this community are weakly interconnected._