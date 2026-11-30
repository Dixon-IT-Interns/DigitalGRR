using Microsoft.Data.SqlClient;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Authentication;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Encodings.Web;
using Microsoft.Extensions.Options;
using System.Data;
var builder = WebApplication.CreateBuilder(args);
builder.WebHost.ConfigureKestrel(o => o.Limits.MaxRequestBodySize = 100_000_000);
var cs = builder.Configuration.GetConnectionString("GRR") ?? throw new InvalidOperationException("Configure ConnectionStrings:GRR before running.");
builder.Services.AddSingleton(new AdminTabSessionStore(cs));
builder.Services.AddAuthentication("TabSession").AddScheme<AuthenticationSchemeOptions, AdminTabAuthenticationHandler>("TabSession", _ => { });
builder.Services.AddAuthorization();
var app = builder.Build();
var json = new JsonSerializerOptions(JsonSerializerDefaults.Web);
var gate = new object();
string? Read(string key) { using var c=new SqlConnection(cs); c.Open(); using var q=c.CreateCommand(); q.CommandText="SELECT [Value] FROM dbo.GrrStore WHERE [Key]=@k"; q.Parameters.AddWithValue("@k",key); return q.ExecuteScalar() as string; }
void Write(string key, object value) { using var c=new SqlConnection(cs); c.Open(); using var q=c.CreateCommand(); q.CommandText="SET XACT_ABORT ON; BEGIN TRANSACTION; UPDATE dbo.GrrStore WITH (UPDLOCK, SERIALIZABLE) SET [Value]=@v WHERE [Key]=@k; IF @@ROWCOUNT=0 INSERT INTO dbo.GrrStore ([Key],[Value]) VALUES (@k,@v); COMMIT TRANSACTION;"; q.Parameters.AddWithValue("@k",key); q.Parameters.AddWithValue("@v",JsonSerializer.Serialize(value,json)); q.ExecuteNonQuery(); }
void WriteMany(params (string Key, object Value)[] values) { using var c=new SqlConnection(cs); c.Open(); using var t=c.BeginTransaction(); foreach(var item in values){using var q=c.CreateCommand(); q.Transaction=t; q.CommandText="SET XACT_ABORT ON; UPDATE dbo.GrrStore WITH (UPDLOCK, SERIALIZABLE) SET [Value]=@v WHERE [Key]=@k; IF @@ROWCOUNT=0 INSERT INTO dbo.GrrStore ([Key],[Value]) VALUES (@k,@v);"; q.Parameters.AddWithValue("@k",item.Key); q.Parameters.AddWithValue("@v",JsonSerializer.Serialize(item.Value,json)); q.ExecuteNonQuery();} t.Commit(); }
T? Get<T>(string key) => Read(key) is string s ? JsonSerializer.Deserialize<T>(s,json) : default;
List<AdminAccount> ReadAdminAccounts()
{
    lock(gate)
    {
        var accounts=Get<List<AdminAccount>>("admin-users");
        if(accounts is not null)return accounts;
        var legacy=Get<Credentials>("admin");
        if(legacy is null)return new List<AdminAccount>();
        accounts=new List<AdminAccount>{new(Guid.NewGuid().ToString("N"),legacy.Username,legacy.Password)};
        Write("admin-users",accounts);
        return accounts;
    }
}
List<Project> ReadProjects() { using var c=new SqlConnection(cs); c.Open(); using var q=c.CreateCommand(); q.CommandText="SELECT [Value] FROM dbo.GrrStore WHERE [Key] LIKE 'project:%' ORDER BY [Id] DESC"; using var r=q.ExecuteReader(); var list=new List<Project>(); while(r.Read())list.Add(JsonSerializer.Deserialize<Project>(r.GetString(0),json)!); return list; }
string ModelBankKey(string modelName) => "modelbank:"+Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(modelName.Trim().ToUpperInvariant())));
bool ModelExists(string modelName) => ReadProjects().Any(p=>string.Equals(p.ModelName,modelName,StringComparison.OrdinalIgnoreCase));
bool ValidBank(Sample[]? samples) => samples is { Length: 30 } && !samples.Any(s=>s is null) && samples.Count(s=>s.Standard=="OK")==15 && samples.Count(s=>s.Standard=="NG")==15 && samples.All(s=>!string.IsNullOrWhiteSpace(s.ImageData)&&s.ImageData.StartsWith("data:image/"));
Sample[] NormalizeBank(Sample[] samples) => samples.Select((s,i)=>s with {SampleId=i+1,Label=$"Sample #{i+1:00}"}).ToArray();
using(var c=new SqlConnection(cs)){c.Open(); using var q=c.CreateCommand(); q.CommandText="IF OBJECT_ID(N'dbo.GrrStore', N'U') IS NULL THROW 50001, 'Run Database/Setup.sql first', 1;"; q.ExecuteNonQuery();}
var hasher=new PasswordHasher<string>();
app.UseDefaultFiles(); app.UseStaticFiles(); app.UseAuthentication();
app.UseAuthorization();
app.MapGet("/api/status",()=>new { configured=Get<Sample[]>("MasterReferenceImages")?.Length==30, adminExists=ReadAdminAccounts().Count>0 });
app.MapPost("/api/admin/setup",(Credentials input,AdminTabSessionStore sessions)=>{
    var username=input.Username?.Trim()??string.Empty;
    if(string.IsNullOrWhiteSpace(username)||username.Length>200||string.IsNullOrWhiteSpace(input.Password)||input.Password.Length<8)return Results.BadRequest("Username and a password of at least 8 characters are required");
    AdminAccount account;
    lock(gate)
    {
        var accounts=ReadAdminAccounts();
        var existing=accounts.FirstOrDefault(a=>string.Equals(a.Username,username,StringComparison.OrdinalIgnoreCase));
        if(existing is not null)
        {
            if(hasher.VerifyHashedPassword(existing.Username,existing.PasswordHash,input.Password)==PasswordVerificationResult.Failed)return Results.Unauthorized();
            account=existing;
        }
        else
        {
            account=new AdminAccount(Guid.NewGuid().ToString("N"),username,hasher.HashPassword(username,input.Password));
            accounts.Add(account);
            Write("admin-users",accounts);
        }
    }
    return Results.Ok(new {id=account.Id,username=account.Username,token=sessions.Create(account)});
});
app.MapPost("/api/admin/login",(Credentials input,AdminTabSessionStore sessions)=>{if(input.Password is null)return Results.Unauthorized();var account=ReadAdminAccounts().FirstOrDefault(a=>string.Equals(a.Username,input.Username,StringComparison.OrdinalIgnoreCase));if(account is null||hasher.VerifyHashedPassword(account.Username,account.PasswordHash,input.Password)==PasswordVerificationResult.Failed)return Results.Unauthorized();return Results.Ok(new {id=account.Id,username=account.Username,token=sessions.Create(account)});});
app.MapPost("/api/admin/logout",(HttpContext c,AdminTabSessionStore sessions)=>{sessions.Revoke(c.Request.Headers["X-Admin-Session"].ToString());return Results.Ok();});
app.MapPost("/api/admin/credentials",(Change input,HttpContext c)=>{
    AdminAccount? updated=null;
    var currentId=c.User.FindFirstValue(ClaimTypes.NameIdentifier);
    lock(gate)
    {
        var accounts=ReadAdminAccounts();
        var index=accounts.FindIndex(a=>a.Id==currentId);
        if(index<0||input.CurrentPassword is null||hasher.VerifyHashedPassword(accounts[index].Username,accounts[index].PasswordHash,input.CurrentPassword)==PasswordVerificationResult.Failed)return Results.Unauthorized();
        var username=input.Username?.Trim()??string.Empty;
        if(string.IsNullOrWhiteSpace(username)||username.Length>200||string.IsNullOrWhiteSpace(input.Password)||input.Password.Length<8)return Results.BadRequest("Username and a password of at least 8 characters are required");
        if(accounts.Any(a=>a.Id!=accounts[index].Id&&string.Equals(a.Username,username,StringComparison.OrdinalIgnoreCase)))return Results.Conflict("An admin with this username already exists");
        updated=accounts[index] with {Username=username,PasswordHash=hasher.HashPassword(username,input.Password)};
        accounts[index]=updated;
        Write("admin-users",accounts);
    }
    return Results.Ok(new {username=updated.Username});
}).RequireAuthorization();
app.MapGet("/api/admin/users",(HttpContext c)=>ReadAdminAccounts().OrderBy(a=>a.Username,StringComparer.OrdinalIgnoreCase).Select(a=>new AdminUserView(a.Id,a.Username,string.Equals(a.Id,c.User.FindFirstValue(ClaimTypes.NameIdentifier),StringComparison.Ordinal))).ToArray()).RequireAuthorization();
app.MapPost("/api/admin/users",(AdminUserCreateInput input)=>{
    var username=input.Username?.Trim()??string.Empty;
    if(string.IsNullOrWhiteSpace(username)||username.Length>200||string.IsNullOrWhiteSpace(input.Password)||input.Password.Length<8)return Results.BadRequest("Username and a password of at least 8 characters are required");
    lock(gate)
    {
        var accounts=ReadAdminAccounts();
        if(accounts.Any(a=>string.Equals(a.Username,username,StringComparison.OrdinalIgnoreCase)))return Results.Conflict("An admin with this username already exists");
        accounts.Add(new AdminAccount(Guid.NewGuid().ToString("N"),username,hasher.HashPassword(username,input.Password)));
        Write("admin-users",accounts);
    }
    return Results.Ok();
}).RequireAuthorization();
app.MapPut("/api/admin/users/{id}",(string id,AdminUserUpdateInput input,HttpContext c)=>{
    var username=input.Username?.Trim()??string.Empty;
    if(string.IsNullOrWhiteSpace(username)||username.Length>200)return Results.BadRequest("A valid username is required");
    AdminAccount? updated=null;
    var wasCurrent=false;
    lock(gate)
    {
        var accounts=ReadAdminAccounts();
        var index=accounts.FindIndex(a=>a.Id==id);
        if(index<0)return Results.NotFound();
        if(accounts.Any(a=>a.Id!=id&&string.Equals(a.Username,username,StringComparison.OrdinalIgnoreCase)))return Results.Conflict("An admin with this username already exists");
        if(!string.IsNullOrEmpty(input.Password)&&input.Password.Length<8)return Results.BadRequest("Passwords must contain at least 8 characters");
        wasCurrent=string.Equals(accounts[index].Id,c.User.FindFirstValue(ClaimTypes.NameIdentifier),StringComparison.Ordinal);
        updated=accounts[index] with {Username=username,PasswordHash=string.IsNullOrEmpty(input.Password)?accounts[index].PasswordHash:hasher.HashPassword(username,input.Password)};
        accounts[index]=updated;
        Write("admin-users",accounts);
    }
    return Results.Ok(new AdminUserView(updated!.Id,updated.Username,wasCurrent));
}).RequireAuthorization();
app.MapDelete("/api/admin/users/{id}",(string id,HttpContext c)=>{lock(gate){var accounts=ReadAdminAccounts();var index=accounts.FindIndex(a=>a.Id==id);if(index<0)return Results.NotFound();if(accounts.Count<=1)return Results.Conflict("At least one admin account must remain");if(string.Equals(accounts[index].Id,c.User.FindFirstValue(ClaimTypes.NameIdentifier),StringComparison.Ordinal))return Results.Conflict("You cannot delete the currently signed-in admin");accounts.RemoveAt(index);Write("admin-users",accounts);}return Results.Ok();}).RequireAuthorization();
app.MapGet("/api/admin/bank",()=>Get<Sample[]>("MasterReferenceImages")??Array.Empty<Sample>()).RequireAuthorization();
app.MapPut("/api/admin/bank",(Sample[] samples)=>{if(!ValidBank(samples))return Results.BadRequest("30 images, 15 OK and 15 NG required");lock(gate)Write("MasterReferenceImages",NormalizeBank(samples));return Results.Ok();}).RequireAuthorization();
app.MapGet("/api/admin/projects",()=>ReadProjects()).RequireAuthorization();
app.MapPost("/api/admin/projects",(ProjectInput input)=>{var projectName=input.ProjectName?.Trim();var modelName=input.ModelName?.Trim();if(string.IsNullOrWhiteSpace(projectName)||string.IsNullOrWhiteSpace(modelName))return Results.BadRequest("Project name and model name are required");if(projectName.Length>200||modelName.Length>200)return Results.BadRequest("Project and model names must be 200 characters or fewer");var project=new Project(Guid.NewGuid().ToString(),projectName,modelName,DateTimeOffset.UtcNow);lock(gate)Write("project:"+project.ProjectId,project);return Results.Ok(project);}).RequireAuthorization();
app.MapGet("/api/admin/models",()=>ReadProjects().Select(p=>p.ModelName).Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(n=>n,StringComparer.OrdinalIgnoreCase)).RequireAuthorization();
app.MapGet("/api/admin/model-bank",(string? modelName)=>{if(string.IsNullOrWhiteSpace(modelName))return Results.BadRequest("Model name is required");var name=modelName.Trim();if(!ModelExists(name))return Results.NotFound("Model not found");return Results.Ok(Get<Sample[]>(ModelBankKey(name))??Array.Empty<Sample>());}).RequireAuthorization();
app.MapPut("/api/admin/model-bank",(ModelBankInput input)=>{var name=input.ModelName?.Trim();if(string.IsNullOrWhiteSpace(name)||input.Samples==null)return Results.BadRequest("Model name and image bank are required");if(!ModelExists(name))return Results.NotFound("Model not found");if(!ValidBank(input.Samples))return Results.BadRequest("30 images, 15 OK and 15 NG required");var bank=NormalizeBank(input.Samples);lock(gate)WriteMany((ModelBankKey(name),bank),("MasterReferenceImages",bank));return Results.Ok();}).RequireAuthorization();
app.MapGet("/api/samples",()=> (Get<Sample[]>("MasterReferenceImages")??Array.Empty<Sample>()).OrderBy(s=>s.Standard=="OK"?0:1).ThenBy(s=>s.SampleId).Select(s=>new {s.SampleId,s.Label,s.ImageData}));
app.MapPost("/api/assessments",(Assessment a)=>{lock(gate){var MasterReferenceImages=Get<Sample[]>("MasterReferenceImages");if(MasterReferenceImages==null||string.IsNullOrWhiteSpace(a.OperatorName)||string.IsNullOrWhiteSpace(a.OperatorId)||!Guid.TryParse(a.SessionId,out _))return Results.BadRequest();if(Read("report:"+a.SessionId)!=null)return Results.Conflict(); var map=MasterReferenceImages.ToDictionary(s=>s.SampleId);bool Valid(Response[] r)=>r.Length==30&&r.Select(x=>x.SampleId).Distinct().Count()==30&&r.All(x=>map.ContainsKey(x.SampleId)&&new[]{"OK","NG","UNANSWERED"}.Contains(x.Answer)&&double.IsFinite(x.TimeTakenSec)&&x.TimeTakenSec>=0&&x.TimeTakenSec<=30);if(!Valid(a.Trial1Responses)||!Valid(a.Trial2Responses))return Results.BadRequest("Invalid responses");var t1=Score(a.Trial1Responses,map);var t2=Score(a.Trial2Responses,map);var correct=t1.Correct+t2.Correct;var accuracy=Math.Round(correct*100.0/60,1);var verdict=accuracy>=80?"PASS":"FAIL";var report=new {reportId=a.SessionId,a.OperatorName,a.OperatorId,completedAt=DateTimeOffset.UtcNow,trial1=t1,trial2=t2,overall=new {totalInspected=60,totalCorrect=correct,totalWrong=t1.Wrong+t2.Wrong,totalUnanswered=t1.Unanswered+t2.Unanswered,overallAccuracy=accuracy,overallAvgTime=Math.Round((t1.TotalTime+t2.TotalTime)/60,1),verdict}};Write("report:"+a.SessionId,report);return Results.Ok(new {verdict});}});
app.MapGet("/api/admin/reports",()=>{using var c=new SqlConnection(cs);c.Open();using var q=c.CreateCommand();q.CommandText="SELECT [Value] FROM dbo.GrrStore WHERE [Key] LIKE 'report:%' ORDER BY [Id] DESC";using var r=q.ExecuteReader();var list=new List<JsonElement>();while(r.Read())list.Add(JsonSerializer.Deserialize<JsonElement>(r.GetString(0)));return list;}).RequireAuthorization();
app.MapDelete("/api/admin/reports",()=>{lock(gate){using var c=new SqlConnection(cs);c.Open();using var q=c.CreateCommand();q.CommandText="DELETE FROM dbo.GrrStore WHERE [Key] LIKE 'report:%'";q.ExecuteNonQuery();}return Results.Ok();}).RequireAuthorization();
app.Run();
static Trial Score(Response[] responses,Dictionary<int,Sample> map){var details=responses.Select(r=>{var s=map[r.SampleId];return new Detail(r.SampleId,s.Label,s.Standard,s.Standard=="NG"?s.NgDescription:"",r.Answer,r.Answer=="NG"?r.NgDescription:"",r.Answer=="UNANSWERED"?"UNANSWERED":r.Answer==s.Standard?"CORRECT":"WRONG",r.TimeTakenSec);}).ToArray();int correct=details.Count(d=>d.Status=="CORRECT"),wrong=details.Count(d=>d.Status=="WRONG");double time=details.Sum(d=>d.TimeTakenSec);return new Trial(correct,wrong,30-correct-wrong,Math.Round(correct*100.0/30,1),Math.Round(time/30,1),Math.Round(time,1),details);}
record Credentials(string Username,string Password);
record Change(string CurrentPassword,string Username,string Password);
record AdminAccount(string Id,string Username,string PasswordHash);
record AdminUserView(string Id,string Username,bool IsCurrent);
record AdminUserCreateInput(string Username,string Password);
record AdminUserUpdateInput(string Username,string? Password);
record ProjectInput(string ProjectName,string ModelName);
record Project(string ProjectId,string ProjectName,string ModelName,DateTimeOffset CreatedAt);
record ModelBankInput(string ModelName,Sample[] Samples);
record Sample(int SampleId,string Label,string ImageData,string Standard,string NgDescription);
record Response(int SampleId,string Answer,string NgDescription,double TimeTakenSec);
record Assessment(string SessionId,string OperatorName,string OperatorId,Response[] Trial1Responses,Response[] Trial2Responses);
record Detail(int SampleId,string SampleLabel,string Expected,string RefNgDesc,string Answer,string OpNgDesc,string Status,double TimeTakenSec);
record Trial(int Correct,int Wrong,int Unanswered,double Accuracy,double AvgTime,double TotalTime,Detail[] Details);
record AdminTabSession(string AdminId,DateTimeOffset ExpiresAt);

sealed class AdminTabSessionStore(string connectionString)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public string Create(AdminAccount account)
    {
        var token=Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+','-').Replace('/','_');
        Write(TokenKey(token),new AdminTabSession(account.Id,DateTimeOffset.UtcNow.AddHours(8)));
        return token;
    }

    public AdminAccount? Authenticate(string token)
    {
        var session=Read<AdminTabSession>(TokenKey(token));
        if(session is null)return null;
        if(session.ExpiresAt<=DateTimeOffset.UtcNow){Revoke(token);return null;}
        var accounts=Read<List<AdminAccount>>("admin-users");
        return accounts?.FirstOrDefault(account=>account.Id==session.AdminId);
    }

    public void Revoke(string token)
    {
        if(string.IsNullOrWhiteSpace(token))return;
        using var connection=new SqlConnection(connectionString);
        connection.Open();
        using var command=connection.CreateCommand();
        command.CommandText="DELETE FROM dbo.GrrStore WHERE [Key]=@key";
        command.Parameters.Add("@key",SqlDbType.NVarChar,200).Value=TokenKey(token);
        command.ExecuteNonQuery();
    }

    private T? Read<T>(string key)
    {
        using var connection=new SqlConnection(connectionString);
        connection.Open();
        using var command=connection.CreateCommand();
        command.CommandText="SELECT [Value] FROM dbo.GrrStore WHERE [Key]=@key";
        command.Parameters.Add("@key",SqlDbType.NVarChar,200).Value=key;
        var value=command.ExecuteScalar() as string;
        return value is null?default:JsonSerializer.Deserialize<T>(value,Json);
    }

    private void Write(string key,object value)
    {
        using var connection=new SqlConnection(connectionString);
        connection.Open();
        using var command=connection.CreateCommand();
        command.CommandText="SET XACT_ABORT ON; BEGIN TRANSACTION; UPDATE dbo.GrrStore WITH (UPDLOCK, SERIALIZABLE) SET [Value]=@value WHERE [Key]=@key; IF @@ROWCOUNT=0 INSERT INTO dbo.GrrStore ([Key],[Value]) VALUES (@key,@value); COMMIT TRANSACTION;";
        command.Parameters.Add("@key",SqlDbType.NVarChar,200).Value=key;
        command.Parameters.Add("@value",SqlDbType.NVarChar,-1).Value=JsonSerializer.Serialize(value,Json);
        command.ExecuteNonQuery();
    }

    private static string TokenKey(string token)=>"admin-session:"+Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token)));
}

sealed class AdminTabAuthenticationHandler(
    IOptionsMonitor<AuthenticationSchemeOptions> options,
    ILoggerFactory logger,
    UrlEncoder encoder,
    AdminTabSessionStore sessions)
    : AuthenticationHandler<AuthenticationSchemeOptions>(options,logger,encoder)
{
    protected override Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        var token=Request.Headers["X-Admin-Session"].ToString();
        if(string.IsNullOrWhiteSpace(token))return Task.FromResult(AuthenticateResult.NoResult());
        var account=sessions.Authenticate(token);
        if(account is null)return Task.FromResult(AuthenticateResult.Fail("Invalid or expired admin session"));
        var claims=new[]{new Claim(ClaimTypes.NameIdentifier,account.Id),new Claim(ClaimTypes.Name,account.Username)};
        var ticket=new AuthenticationTicket(new ClaimsPrincipal(new ClaimsIdentity(claims,Scheme.Name)),Scheme.Name);
        return Task.FromResult(AuthenticateResult.Success(ticket));
    }
}
