# Padget Electronics Digital GRR — ASP.NET Core backend

## Windows quick start
Install .NET 8 SDK (not just runtime). Extract the ZIP, open PowerShell in the folder containing GRR.csproj, and run:

```powershell
dotnet restore
dotnet build
dotnet run --urls http://localhost:5000
```
Open http://localhost:5000 in Chrome or Edge. Do not double-click index.html. The frontend and API share the same origin. Run Database/Setup.sql in SSMS before starting a new installation. For an existing installation, stop the app and run Database/Migrations/20261221_AdminReferenceOwnership.sql before restarting; this adds nullable category ownership and removes the global category-name uniqueness rule without assigning existing categories or images to an admin. Existing shared reference records remain preserved but unavailable to admins until ownership is confirmed and migrated explicitly. The app migrates existing dbo.GrrStore account and report data on startup; legacy reference entries are intentionally left unassigned. The app account needs SELECT, INSERT, UPDATE and DELETE on the GRR tables and SELECT on dbo.GrrStore for the one-time migration. Edit appsettings.json to match your SQL Server instance (default: localhost with Windows Authentication). For SQL authentication use the ConnectionStrings__GRR environment variable; do not commit passwords. Provision the initial SuperAdmin using the instructions below, then create admin accounts from the SuperAdmin console. Each admin creates and configures their own categories and 30 samples before locking Admin and running operator trials. Unsaved image drafts are saved automatically when locking Admin if they contain exactly 30 images (15 OK + 15 NG); incomplete drafts prevent the switch. Existing browser-only reference banks and reports are not imported.

New reference images are stored outside `wwwroot`, under `uploads/reference/{hashed-AdminId}/{CategoryId}/`, and SQL Server stores an internal file marker in `dbo.CategorySamples.ImageData`. Image data is returned only through authenticated admin or assessment-context APIs; direct `/uploads/reference/...` URLs are not served.

## API
GET /api/status and /api/samples: readiness and images without answer keys; samples use the category bound to the assessment context.
POST /api/admin/login and /api/admin/logout: per-tab admin authentication.
POST /api/admin/assessment-context: issues a limited report-owner context bound to the selected category before admin access is locked for operator mode.
GET /api/assessment-owner and POST /api/assessments: validate the limited report-owner context; each report stores the required conducted-by name and is stored under that admin ID.
GET and DELETE /api/admin/reports: only the signed-in admin's reports.
POST /api/admin/credentials: credential changes.
POST /api/superadmin/login and POST /api/superadmin/logout: separate SuperAdmin sign-in and sign-out.
GET /api/superadmin/admins, POST /api/superadmin/admins, PUT /api/superadmin/admins/{id}, and DELETE /api/superadmin/admins/{id}: manage admin accounts.
GET /api/superadmin/reports: view reports across all admins; reports identify their owning admin account.
POST /api/superadmin/credentials: change SuperAdmin username and password.
GET and POST /api/admin/categories: list and create categories owned by the authenticated Admin ID. Category names may be reused by different admins.
PUT and DELETE /api/admin/categories: rename or delete only the authenticated admin's categories and associated image banks.
GET and PUT /api/admin/category-bank: protected, admin- and category-specific 30-image reference banks (15 OK + 15 NG).
GET and PUT /api/admin/category-issues: manage up to 50 optional NG issue types for the authenticated admin's categories.
GET /api/assessment-issues: retrieve issue types for the category bound to the active assessment context.
POST /api/assessments: validates two sets of 30 responses and computes scores on the server.
GET and DELETE /api/admin/reports: protected report history.

## Scope and limitations
This is a development implementation, not a production-certified inspection system. Operator identity, timing and in-progress session state remain client-managed. The backend validates and scores completed assessments but does not authenticate operators or enforce timers. Each admin-created reference category has its own 30-image bank (15 OK + 15 NG), independently associated with its Admin ID; only that admin's categories appear in its setup and assessment picker. Admins can configure up to 50 optional NG issue types per category, which operators can select from a dropdown during assessment. Existing shared categories, images and issue types are preserved with a null Admin ID and are not exposed to any admin until ownership has been confirmed. A selected category is bound to an assessment context that includes the owning Admin ID, and the server uses that admin's bank for image delivery and scoring. Reports record the Admin ID. Renaming a category retains its images and issue types, while deleting it removes only that admin's category and data; reports already created are retained. Categories with an unexpired assessment-owner context cannot be renamed or deleted. After Trial 2, the operator must enter the conducted-by name before the report is submitted. An admin must sign in in the same tab before an operator assessment can start. When switching to operator mode, the server issues a separate, limited report-owner context and then admin-page access is locked; the assessment can finish without asking the admin to sign in again. Reports are stored under that admin ID, and report history/deletion is scoped to that admin. Older reports without an admin ID are not shown in regular admin report history. Direct image URLs are blocked; image bytes are delivered only from authenticated admin APIs or the limited assessment context. Switching admin sessions clears the previous admin's in-memory images, drafts, selected category, issue types and interrupted assessment state. Admin authentication and report-owner contexts are isolated per browser tab using tokens held in `sessionStorage`; both expire after eight hours. Admin accounts can only be created and managed in the authenticated SuperAdmin console; admins sign in with credentials provisioned there. For production add versioned banks, server-managed assessment sessions, employee authentication, HTTPS, login rate limiting, audit logs, backups and deployment-specific configuration. GRR uses separate relational tables for admins, categories, samples, issue types, reports, assessment trials and responses, and sign-in sessions. Existing dbo.GrrStore account and report data is migrated at startup and the original table is kept unchanged as a backup; the app no longer uses it afterward. Legacy Project/Model records and unowned legacy reference data remain preserved but are not loaded into the admin-owned tables. The updated setup removes empty Project/Model tables left by earlier setup scripts; populated tables are preserved. Previously active admin, SuperAdmin and assessment-owner sessions are invalidated during migration, so start/sign in again. SQL Server must be installed or reachable.

### Database tables
| Table | Contents |
|---|---|
| `Admins`, `SuperAdmins` | Usernames and password hashes |
| `Categories`, `CategorySamples`, `CategoryIssueTypes` | Admin-owned or preserved unowned categories, their images and NG issue types |
| `Assessments`, `AssessmentTrials`, `AssessmentResponses` | Report summary, trial scores and per-sample responses |
| `AdminSessions`, `SuperAdminSessions`, `AssessmentOwnerSessions` | Hashed session tokens and expiry times |

The default TrustServerCertificate=True is for local development only; use a trusted server certificate and TrustServerCertificate=False in production.

## SuperAdmin
The SuperAdmin console is separate from regular admin accounts. It can manage admin accounts, view all admins' reports, change its own credentials, and sign out. To provision the initial SuperAdmin on a new database, set `SuperAdmin:Username` and `SuperAdmin:Password` in .NET user secrets for local development or in deployment environment variables, then start the application. For example, from the folder containing `GRR.csproj`, run `dotnet user-secrets set "SuperAdmin:Username" "<username>"` and `dotnet user-secrets set "SuperAdmin:Password" "<password>"`. The password must be at least eight characters. The application stores a password hash in SQL Server; once provisioned, the database account is authoritative and changing these bootstrap settings does not overwrite it. Use the same SQL Server database from each laptop to share SuperAdmin credentials, admin accounts, and reports. Keep secrets out of source control and configure a strong deployment-specific password.
