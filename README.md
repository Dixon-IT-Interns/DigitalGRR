# Padget Electronics Digital GRR — ASP.NET Core backend

## Windows quick start
Install .NET 8 SDK (not just runtime). Extract the ZIP, open PowerShell in the folder containing GRR.csproj, and run:

```powershell
dotnet restore
dotnet build
dotnet run --urls http://localhost:5000
```
Open http://localhost:5000 in Chrome or Edge. Do not double-click index.html. The frontend and API share the same origin. Run Database/Setup.sql in SSMS before starting the application. For an existing installation, stop the app, run the updated script, grant the app account access to the new tables, then restart; the app migrates existing dbo.GrrStore data on startup. The app account needs SELECT, INSERT, UPDATE and DELETE on the GRR tables and SELECT on dbo.GrrStore for the one-time migration. Edit appsettings.json to match your SQL Server instance (default: localhost with Windows Authentication). For SQL authentication use the ConnectionStrings__GRR environment variable; do not commit passwords. Provision the initial SuperAdmin using the instructions below, then create admin accounts from the SuperAdmin console. Create a category and configure its 30 samples before locking Admin and running operator trials. Unsaved image drafts are saved automatically when locking Admin if they contain exactly 30 images (15 OK + 15 NG); incomplete drafts prevent the switch. Existing browser-only reference banks and reports are not imported.

Reference images are stored under `wwwroot/uploads/reference/{CategoryId}/` inside the project/deployment. SQL Server stores each relative image URL (for example `/uploads/reference/2/sample-01.jpg`) in `dbo.CategorySamples.ImageData`, not the full base64 payload.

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
GET and PUT /api/admin/bank: legacy reference-bank compatibility endpoints; this bank is not listed as an assessment category.
GET /api/admin/categories and POST /api/admin/categories: list and create reference-image categories.
PUT and DELETE /api/admin/categories: rename or delete non-default categories and their associated image banks.
GET and PUT /api/admin/category-bank: protected, category-specific 30-image reference banks (15 OK + 15 NG).
GET and PUT /api/admin/category-issues: manage up to 50 optional NG issue types for each reference category.
GET /api/assessment-issues: retrieve issue types for the category bound to the active assessment context.
POST /api/assessments: validates two sets of 30 responses and computes scores on the server.
GET and DELETE /api/admin/reports: protected report history.

## Scope and limitations
This is a development implementation, not a production-certified inspection system. Operator identity, timing and in-progress session state remain client-managed. The backend validates and scores completed assessments but does not authenticate operators or enforce timers. Each admin-created reference category has its own 30-image bank (15 OK + 15 NG); only created categories appear in the category list and picker. Admins can configure up to 50 optional NG issue types per category, which operators can select from a dropdown during assessment. The legacy Default reference bank remains stored for compatibility but is not available for new assessments. A selected category is bound to the limited assessment context when Admin is locked, and the server uses that category's bank for image delivery and scoring. Reports record the category. Renaming a category retains its images and issue types, while deleting it removes both; reports already created are retained. Categories with an unexpired assessment-owner context cannot be renamed or deleted. After Trial 2, the operator must enter the conducted-by name before the report is submitted. An admin must sign in in the same tab before an operator assessment can start. When switching to operator mode, the server issues a separate, limited report-owner context and then admin-page access is locked; the assessment can finish without asking the admin to sign in again. Reports are stored under that admin ID, and report history/deletion is scoped to that admin. Older reports without an admin ID are not shown in regular admin report history. Do not modify a category's reference bank during active assessments; scoring uses the current bank. Admin authentication and report-owner contexts are isolated per browser tab using tokens held in `sessionStorage`; both expire after eight hours. Admin accounts can only be created and managed in the authenticated SuperAdmin console; admins sign in with credentials provisioned there. For production add versioned banks, server-managed assessment sessions, employee authentication, HTTPS, login rate limiting, audit logs, backups and deployment-specific configuration. GRR uses separate relational tables for admins, categories, samples, issue types, reports, assessment trials and responses, and sign-in sessions. Existing dbo.GrrStore data is migrated at startup and the original table is kept unchanged as a backup; the app no longer uses it afterward. Legacy Project/Model records remain in that backup and are not migrated because the application does not use them. The updated setup removes empty Project/Model tables left by earlier setup scripts; populated tables are preserved. Previously active admin, SuperAdmin and assessment-owner sessions are invalidated during migration, so start/sign in again. SQL Server must be installed or reachable.

### Database tables
| Table | Contents |
|---|---|
| `Admins`, `SuperAdmins` | Usernames and password hashes |
| `Categories`, `CategorySamples`, `CategoryIssueTypes` | Reference categories, their images and NG issue types |
| `Assessments`, `AssessmentTrials`, `AssessmentResponses` | Report summary, trial scores and per-sample responses |
| `AdminSessions`, `SuperAdminSessions`, `AssessmentOwnerSessions` | Hashed session tokens and expiry times |

The default TrustServerCertificate=True is for local development only; use a trusted server certificate and TrustServerCertificate=False in production.

## SuperAdmin
The SuperAdmin console is separate from regular admin accounts. It can manage admin accounts, view all admins' reports, change its own credentials, and sign out. To provision the initial SuperAdmin on a new database, set `SuperAdmin:Username` and `SuperAdmin:Password` in .NET user secrets for local development or in deployment environment variables, then start the application. For example, from the folder containing `GRR.csproj`, run `dotnet user-secrets set "SuperAdmin:Username" "<username>"` and `dotnet user-secrets set "SuperAdmin:Password" "<password>"`. The password must be at least eight characters. The application stores a password hash in SQL Server; once provisioned, the database account is authoritative and changing these bootstrap settings does not overwrite it. Use the same SQL Server database from each laptop to share SuperAdmin credentials, admin accounts, and reports. Keep secrets out of source control and configure a strong deployment-specific password.
