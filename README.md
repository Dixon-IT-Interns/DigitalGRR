# Padget Electronics Digital GRR — ASP.NET Core backend

## Windows quick start
Install .NET 8 SDK (not just runtime). Extract the ZIP, open PowerShell in the folder containing GRR.csproj, and run:

```powershell
dotnet restore
dotnet build
dotnet run --urls http://localhost:5000
```
Open http://localhost:5000 in Chrome or Edge. Do not double-click index.html. The frontend and API share the same origin. Run Database/Setup.sql in SSMS before starting the application. Edit appsettings.json to match your SQL Server instance (default: localhost with Windows Authentication). For SQL authentication use the ConnectionStrings__GRR environment variable; do not commit passwords. The application account needs SELECT, INSERT, UPDATE and DELETE on dbo.GrrStore. Set up the first admin locally (minimum eight-character password) before exposing the application to a network. Configure 30 samples, then run both operator trials and check the admin report dashboard. Existing browser-only reference banks and reports are not imported.

## API
GET /api/status and /api/samples: readiness and images without answer keys.
POST /api/admin/setup: create an admin account, or sign into the existing account when the username and password match.
POST /api/admin/login and /api/admin/logout: per-tab admin authentication.
POST /api/admin/credentials: credential changes.
GET and PUT /api/admin/bank: protected reference bank.
POST /api/assessments: validates two sets of 30 responses and computes scores on the server.
GET and DELETE /api/admin/reports: protected report history.

## Scope and limitations
This is a development implementation, not a production-certified inspection system. Operator identity, timing and in-progress session state remain client-managed. The backend validates and scores completed assessments but does not authenticate operators or enforce timers. Do not modify the reference bank during active assessments; scoring uses the current bank. Admin authentication is isolated per browser tab using a token held in `sessionStorage`; admin tokens expire after eight hours. A new tab/device can show account creation independently, and matching credentials reuse the existing account ID. **Public admin account creation is enabled:** anyone who can reach the site can create an admin account and access admin functions. Restrict access at the network/deployment layer or disable public signup before exposing this application beyond a trusted environment. For production add versioned banks, server-managed assessment sessions, employee authentication, HTTPS, login rate limiting, audit logs, backups and deployment-specific configuration. SQL Server stores JSON records in dbo.GrrStore using parameterized queries. This preserves the existing storage design; it is not a normalized relational schema. SQL Server must be installed or reachable.

The default TrustServerCertificate=True is for local development only; use a trusted server certificate and TrustServerCertificate=False in production.
