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
using System.Globalization;
var builder = WebApplication.CreateBuilder(args);
builder.Configuration.AddUserSecrets<Program>(optional: true);
builder.Configuration.AddEnvironmentVariables();
builder.Configuration.AddCommandLine(args);
builder.WebHost.ConfigureKestrel(o => o.Limits.MaxRequestBodySize = 100_000_000);
var cs = builder.Configuration.GetConnectionString("GRR") ?? throw new InvalidOperationException("Configure ConnectionStrings:GRR before running.");
builder.Services.AddSingleton(new AdminTabSessionStore(cs));
builder.Services.AddAuthentication("TabSession")
    .AddScheme<AuthenticationSchemeOptions, AdminTabAuthenticationHandler>("TabSession", _ => { })
    .AddScheme<AuthenticationSchemeOptions, SuperAdminAuthenticationHandler>("SuperAdminTab", _ => { });
builder.Services.AddAuthorization(options => options.AddPolicy("SuperAdminOnly", policy =>
    policy.AddAuthenticationSchemes("SuperAdminTab").RequireAuthenticatedUser()));
var app = builder.Build();
var json = new JsonSerializerOptions(JsonSerializerDefaults.Web);
var gate = new object();
var uploadRoot=Path.Combine(app.Environment.ContentRootPath,"uploads","reference");
string? Read(string key)
{
    using var c=new SqlConnection(cs); c.Open();
    if(key=="admin-users")
    {
        using var q=c.CreateCommand(); q.CommandText="SELECT AdminId,Username,PasswordHash FROM dbo.Admins ORDER BY Username";
        using var r=q.ExecuteReader(); var values=new List<AdminAccount>();
        while(r.Read())values.Add(new AdminAccount(r.GetString(0),r.GetString(1),r.GetString(2)));
        return JsonSerializer.Serialize(values,json);
    }
    if(key=="superadmin-user")
    {
        using var q=c.CreateCommand(); q.CommandText="SELECT TOP(1) SuperAdminId,Username,PasswordHash FROM dbo.SuperAdmins ORDER BY SuperAdminId";
        using var r=q.ExecuteReader(); return r.Read()?JsonSerializer.Serialize(new SuperAdminAccount(r.GetString(0),r.GetString(1),r.GetString(2)),json):null;
    }
    if(key.StartsWith("report:",StringComparison.Ordinal))
    {
        var report=ReadReport(c,Guid.Parse(key.Substring("report:".Length)));
        return report is null?null:JsonSerializer.Serialize(report,json);
    }
    return null;
}
void Write(string key, object value)
{
    using var c=new SqlConnection(cs); c.Open();
    if(key=="admin-users"){ReplaceAdmins(c,(List<AdminAccount>)value);return;}
    if(key=="superadmin-user"){SaveSuperAdmin(c,(SuperAdminAccount)value);return;}
    if(key.StartsWith("report:",StringComparison.Ordinal)){SaveReport(c,JsonSerializer.SerializeToElement(value,json));return;}
    throw new InvalidOperationException("Unsupported relational data key: "+key);
}
T? Get<T>(string key) => Read(key) is string s ? JsonSerializer.Deserialize<T>(s,json) : default;
string GetAdminId(HttpContext context) => context.User.FindFirstValue(ClaimTypes.NameIdentifier)
    ?? throw new InvalidOperationException("The authenticated Admin ID is missing.");
int? FindOwnedCategoryId(SqlConnection c,string adminId,string name,SqlTransaction? transaction=null)
{
    using var q=c.CreateCommand();q.Transaction=transaction;q.CommandText="SELECT CategoryId FROM dbo.Categories WHERE AdminId=@adminId AND Name=@name AND IsSystem=0";
    q.Parameters.Add("@adminId",SqlDbType.NVarChar,32).Value=adminId;q.Parameters.Add("@name",SqlDbType.NVarChar,100).Value=name;
    var value=q.ExecuteScalar();return value is null||value is DBNull?null:Convert.ToInt32(value);
}
string[] ReadOwnedCategories(SqlConnection c,string adminId)
{
    using var q=c.CreateCommand();q.CommandText="SELECT Name FROM dbo.Categories WHERE AdminId=@adminId AND IsSystem=0 ORDER BY Name";
    q.Parameters.Add("@adminId",SqlDbType.NVarChar,32).Value=adminId;using var r=q.ExecuteReader();var values=new List<string>();
    while(r.Read())values.Add(r.GetString(0));return values.ToArray();
}
string[] GetOwnedCategories(string adminId)
{
    using var c=new SqlConnection(cs);c.Open();return ReadOwnedCategories(c,adminId);
}
Sample[] ReadOwnedSamples(SqlConnection c,string adminId,string categoryName)
{
    var categoryId=FindOwnedCategoryId(c,adminId,categoryName);
    if(categoryId is null)return Array.Empty<Sample>();
    using var q=c.CreateCommand();q.CommandText="SELECT SampleId,Label,ImageData,Standard,NgDescription FROM dbo.CategorySamples WHERE CategoryId=@categoryId ORDER BY SampleId";
    q.Parameters.Add("@categoryId",SqlDbType.Int).Value=categoryId.Value;using var r=q.ExecuteReader();var values=new List<Sample>();
    while(r.Read())values.Add(new Sample(r.GetInt32(0),r.GetString(1),ReadOwnedImage(adminId,categoryId.Value,r.GetString(2)),r.GetString(3),r.GetString(4)));
    return values.ToArray();
}
string ReadOwnedImage(string adminId,int categoryId,string storedImage)
{
    if(storedImage.StartsWith("data:image/",StringComparison.OrdinalIgnoreCase))return storedImage;
    if(!storedImage.StartsWith("file:",StringComparison.Ordinal))throw new InvalidOperationException("Stored reference image is invalid.");
    var fileName=storedImage.Substring("file:".Length);
    if(string.IsNullOrWhiteSpace(fileName)||Path.GetFileName(fileName)!=fileName)throw new InvalidOperationException("Stored reference image is invalid.");
    var adminFolder=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(adminId)));
    var filePath=Path.Combine(uploadRoot,adminFolder,categoryId.ToString(CultureInfo.InvariantCulture),fileName);
    if(!File.Exists(filePath))throw new InvalidOperationException("A saved reference image is missing from storage.");
    var mimeType=Path.GetExtension(fileName).ToLowerInvariant() switch
    {
        ".jpg"=> "image/jpeg",
        ".png"=> "image/png",
        ".webp"=> "image/webp",
        ".gif"=> "image/gif",
        _=>throw new InvalidOperationException("Stored reference image format is invalid.")
    };
    return $"data:{mimeType};base64,{Convert.ToBase64String(File.ReadAllBytes(filePath))}";
}
string SaveOwnedImage(string adminId,int categoryId,int sampleId,string imageData)
{
    var comma=imageData.IndexOf(',');
    if(comma<0||!imageData.StartsWith("data:image/",StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException("A valid image data URL is required.");
    var header=imageData[..comma];
    var extension=header switch
    {
        var h when h.Contains("jpeg",StringComparison.OrdinalIgnoreCase)||h.Contains("jpg",StringComparison.OrdinalIgnoreCase)=>".jpg",
        var h when h.Contains("png",StringComparison.OrdinalIgnoreCase)=>".png",
        var h when h.Contains("webp",StringComparison.OrdinalIgnoreCase)=>".webp",
        var h when h.Contains("gif",StringComparison.OrdinalIgnoreCase)=>".gif",
        _=>throw new InvalidOperationException("Unsupported image format.")
    };
    var bytes=Convert.FromBase64String(imageData[(comma+1)..]);
    if(bytes.Length==0)throw new InvalidOperationException("The selected image is empty.");
    var adminFolder=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(adminId)));
    var categoryFolder=Path.Combine(uploadRoot,adminFolder,categoryId.ToString(CultureInfo.InvariantCulture));
    Directory.CreateDirectory(categoryFolder);
    var fileName=$"sample-{sampleId:D2}-{Guid.NewGuid():N}{extension}";
    var filePath=Path.Combine(categoryFolder,fileName);
    File.WriteAllBytes(filePath,bytes);
    return "file:"+fileName;
}
void ReplaceOwnedSamples(SqlConnection c,string adminId,string categoryName,Sample[] samples)
{
    using var t=c.BeginTransaction();var categoryId=FindOwnedCategoryId(c,adminId,categoryName,t)??throw new InvalidOperationException("Reference category does not exist.");
    using(var delete=c.CreateCommand()){delete.Transaction=t;delete.CommandText="DELETE FROM dbo.CategorySamples WHERE CategoryId=@id";delete.Parameters.Add("@id",SqlDbType.Int).Value=categoryId;delete.ExecuteNonQuery();}
    var savedFiles=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    foreach(var sample in samples)
    {
        var imagePath=SaveOwnedImage(adminId,categoryId,sample.SampleId,sample.ImageData);
        savedFiles.Add(imagePath.Substring("file:".Length));
        using var insert=c.CreateCommand();insert.Transaction=t;insert.CommandText="INSERT INTO dbo.CategorySamples(CategoryId,SampleId,Label,ImageData,Standard,NgDescription) VALUES(@categoryId,@sampleId,@label,@image,@standard,@description)";
        insert.Parameters.Add("@categoryId",SqlDbType.Int).Value=categoryId;insert.Parameters.Add("@sampleId",SqlDbType.Int).Value=sample.SampleId;
        insert.Parameters.Add("@label",SqlDbType.NVarChar,100).Value=sample.Label;insert.Parameters.Add("@image",SqlDbType.NVarChar,-1).Value=imagePath;
        insert.Parameters.Add("@standard",SqlDbType.NVarChar,2).Value=sample.Standard;insert.Parameters.Add("@description",SqlDbType.NVarChar,-1).Value=sample.NgDescription??string.Empty;insert.ExecuteNonQuery();
    }
    t.Commit();
    var folder=Path.Combine(uploadRoot,Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(adminId))),categoryId.ToString(CultureInfo.InvariantCulture));
    foreach(var stale in Directory.GetFiles(folder,"sample-*.*"))
        if(!savedFiles.Contains(Path.GetFileName(stale)))File.Delete(stale);
}
string[] ReadOwnedIssueTypes(SqlConnection c,string adminId,string categoryName)
{
    using var q=c.CreateCommand();q.CommandText="SELECT i.IssueType FROM dbo.CategoryIssueTypes i JOIN dbo.Categories c ON c.CategoryId=i.CategoryId WHERE c.AdminId=@adminId AND c.Name=@name AND c.IsSystem=0 ORDER BY i.IssueType";
    q.Parameters.Add("@adminId",SqlDbType.NVarChar,32).Value=adminId;q.Parameters.Add("@name",SqlDbType.NVarChar,100).Value=categoryName;
    using var r=q.ExecuteReader();var values=new List<string>();while(r.Read())values.Add(r.GetString(0));return values.ToArray();
}
void ReplaceOwnedIssueTypes(SqlConnection c,string adminId,string categoryName,string[] issueTypes)
{
    using var t=c.BeginTransaction();var categoryId=FindOwnedCategoryId(c,adminId,categoryName,t)??throw new InvalidOperationException("Reference category does not exist.");
    using(var delete=c.CreateCommand()){delete.Transaction=t;delete.CommandText="DELETE FROM dbo.CategoryIssueTypes WHERE CategoryId=@id";delete.Parameters.Add("@id",SqlDbType.Int).Value=categoryId;delete.ExecuteNonQuery();}
    foreach(var issue in issueTypes){using var insert=c.CreateCommand();insert.Transaction=t;insert.CommandText="INSERT INTO dbo.CategoryIssueTypes(CategoryId,IssueType) VALUES(@id,@issue)";insert.Parameters.Add("@id",SqlDbType.Int).Value=categoryId;insert.Parameters.Add("@issue",SqlDbType.NVarChar,120).Value=issue;insert.ExecuteNonQuery();}
    t.Commit();
}
Sample[] GetReferenceBank(string adminId,string categoryName)
{
    using var c=new SqlConnection(cs);c.Open();return ReadOwnedSamples(c,adminId,categoryName);
}
string[] GetCategoryIssueTypes(string adminId,string categoryName)
{
    using var c=new SqlConnection(cs);c.Open();return ReadOwnedIssueTypes(c,adminId,categoryName);
}
void ReplaceAdmins(SqlConnection c,List<AdminAccount> accounts)
{
    using var t=c.BeginTransaction();
    var removedIds=new List<string>();
    foreach(var account in accounts)
    {
        using var q=c.CreateCommand(); q.Transaction=t; q.CommandText="UPDATE dbo.Admins SET Username=@username,PasswordHash=@hash WHERE AdminId=@id; IF @@ROWCOUNT=0 INSERT INTO dbo.Admins(AdminId,Username,PasswordHash) VALUES(@id,@username,@hash)";
        q.Parameters.Add("@id",SqlDbType.NVarChar,32).Value=account.Id; q.Parameters.Add("@username",SqlDbType.NVarChar,200).Value=account.Username; q.Parameters.Add("@hash",SqlDbType.NVarChar,500).Value=account.PasswordHash; q.ExecuteNonQuery();
    }
    using(var q=c.CreateCommand()){q.Transaction=t;q.CommandText="SELECT AdminId FROM dbo.Admins";using var r=q.ExecuteReader();var ids=new List<string>();while(r.Read())ids.Add(r.GetString(0));r.Close();foreach(var id in ids.Where(id=>accounts.All(account=>account.Id!=id))){using(var deleteCategories=c.CreateCommand()){deleteCategories.Transaction=t;deleteCategories.CommandText="DELETE FROM dbo.Categories WHERE AdminId=@id";deleteCategories.Parameters.Add("@id",SqlDbType.NVarChar,32).Value=id;deleteCategories.ExecuteNonQuery();}using var delete=c.CreateCommand();delete.Transaction=t;delete.CommandText="DELETE FROM dbo.Admins WHERE AdminId=@id";delete.Parameters.Add("@id",SqlDbType.NVarChar,32).Value=id;delete.ExecuteNonQuery();removedIds.Add(id);}}
    t.Commit();
    foreach(var id in removedIds){var folder=Path.Combine(uploadRoot,Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(id))));if(Directory.Exists(folder))Directory.Delete(folder,true);}
}
void SaveSuperAdmin(SqlConnection c,SuperAdminAccount account)
{
    using var q=c.CreateCommand(); q.CommandText="UPDATE dbo.SuperAdmins SET Username=@username,PasswordHash=@hash WHERE SuperAdminId=@id; IF @@ROWCOUNT=0 INSERT INTO dbo.SuperAdmins(SuperAdminId,Username,PasswordHash) VALUES(@id,@username,@hash)";
    q.Parameters.Add("@id",SqlDbType.NVarChar,32).Value=account.Id; q.Parameters.Add("@username",SqlDbType.NVarChar,200).Value=account.Username; q.Parameters.Add("@hash",SqlDbType.NVarChar,500).Value=account.PasswordHash; q.ExecuteNonQuery();
}
JsonElement? ReadReport(SqlConnection c,Guid reportId)
{
    using var q=c.CreateCommand(); q.CommandText="SELECT AdminId,OperatorName,OperatorId,ConductedBy,CategoryName,CompletedAt,TotalInspected,TotalCorrect,TotalWrong,TotalUnanswered,OverallAccuracy,OverallAvgTime,Verdict FROM dbo.Assessments WHERE ReportId=@id";
    q.Parameters.Add("@id",SqlDbType.UniqueIdentifier).Value=reportId;
    string? adminId; string operatorName,operatorId,conductedBy,categoryName; DateTimeOffset completedAt; int inspected,correct,wrong,unanswered; decimal accuracy,averageTime; string verdict;
    using(var r=q.ExecuteReader())
    {
        if(!r.Read())return null;
        adminId=r.IsDBNull(0)?null:r.GetString(0); operatorName=r.GetString(1);operatorId=r.GetString(2);conductedBy=r.GetString(3);categoryName=r.GetString(4);completedAt=r.GetDateTimeOffset(5);
        inspected=r.GetInt32(6);correct=r.GetInt32(7);wrong=r.GetInt32(8);unanswered=r.GetInt32(9);accuracy=r.GetDecimal(10);averageTime=r.GetDecimal(11);verdict=r.GetString(12);
    }
    Trial ReadTrial(byte number)
    {
        using var trialCommand=c.CreateCommand();trialCommand.CommandText="SELECT Correct,Wrong,Unanswered,Accuracy,AverageTime,TotalTime FROM dbo.AssessmentTrials WHERE ReportId=@id AND TrialNumber=@number";
        trialCommand.Parameters.Add("@id",SqlDbType.UniqueIdentifier).Value=reportId;trialCommand.Parameters.Add("@number",SqlDbType.TinyInt).Value=number;
        using var tr=trialCommand.ExecuteReader();if(!tr.Read())throw new InvalidOperationException("Assessment trial data is missing.");
        var tc=tr.GetInt32(0);var tw=tr.GetInt32(1);var tu=tr.GetInt32(2);var ta=(double)tr.GetDecimal(3);var at=(double)tr.GetDecimal(4);var tt=(double)tr.GetDecimal(5);tr.Close();
        using var detailCommand=c.CreateCommand();detailCommand.CommandText="SELECT SampleId,SampleLabel,Expected,ReferenceNgDescription,Answer,OperatorNgDescription,Status,TimeTakenSec FROM dbo.AssessmentResponses WHERE ReportId=@id AND TrialNumber=@number ORDER BY SampleId";
        detailCommand.Parameters.Add("@id",SqlDbType.UniqueIdentifier).Value=reportId;detailCommand.Parameters.Add("@number",SqlDbType.TinyInt).Value=number;
        using var dr=detailCommand.ExecuteReader();var details=new List<Detail>();while(dr.Read())details.Add(new Detail(dr.GetInt32(0),dr.GetString(1),dr.GetString(2),dr.GetString(3),dr.GetString(4),dr.GetString(5),dr.GetString(6),dr.GetDouble(7)));
        return new Trial(tc,tw,tu,ta,at,tt,details.ToArray());
    }
    var trial1=ReadTrial(1);var trial2=ReadTrial(2);
    return JsonSerializer.SerializeToElement(new {reportId=reportId.ToString(),adminId,operatorName,operatorId,conductedBy,categoryName,completedAt,trial1,trial2,overall=new {totalInspected=inspected,totalCorrect=correct,totalWrong=wrong,totalUnanswered=unanswered,overallAccuracy=(double)accuracy,overallAvgTime=(double)averageTime,verdict}},json);
}
void SaveReport(SqlConnection c,JsonElement value)
{
    var report=JsonSerializer.Deserialize<StoredReport>(value.GetRawText(),json)??throw new InvalidOperationException("Assessment report data is invalid.");
    var operatorName=report.OperatorName??string.Empty;
    var operatorId=report.OperatorId??string.Empty;
    var conductedBy=report.ConductedBy??string.Empty;
    var categoryName=report.CategoryName??"Default";
    var verdict=report.Overall.Verdict??"UNKNOWN";
    if(!string.IsNullOrWhiteSpace(report.AdminId))
    {
        using var ownerCheck=c.CreateCommand();ownerCheck.CommandText="SELECT COUNT(*) FROM dbo.Admins WHERE AdminId=@id";ownerCheck.Parameters.Add("@id",SqlDbType.NVarChar,32).Value=report.AdminId.Length<=32?report.AdminId:"";
        if(report.AdminId.Length>32||Convert.ToInt32(ownerCheck.ExecuteScalar())==0)report=report with {AdminId=null};
    }
    using var t=c.BeginTransaction();var reportId=Guid.Parse(report.ReportId);
    using(var q=c.CreateCommand()){q.Transaction=t;q.CommandText="INSERT INTO dbo.Assessments(ReportId,AdminId,OperatorName,OperatorId,ConductedBy,CategoryName,CompletedAt,TotalInspected,TotalCorrect,TotalWrong,TotalUnanswered,OverallAccuracy,OverallAvgTime,Verdict) VALUES(@id,@adminId,@operatorName,@operatorId,@conductedBy,@categoryName,@completedAt,@inspected,@correct,@wrong,@unanswered,@accuracy,@averageTime,@verdict)";
        q.Parameters.Add("@id",SqlDbType.UniqueIdentifier).Value=reportId;q.Parameters.Add("@adminId",SqlDbType.NVarChar,32).Value=report.AdminId??(object)DBNull.Value;q.Parameters.Add("@operatorName",SqlDbType.NVarChar,200).Value=operatorName;q.Parameters.Add("@operatorId",SqlDbType.NVarChar,200).Value=operatorId;q.Parameters.Add("@conductedBy",SqlDbType.NVarChar,200).Value=conductedBy;q.Parameters.Add("@categoryName",SqlDbType.NVarChar,100).Value=categoryName;q.Parameters.Add("@completedAt",SqlDbType.DateTimeOffset).Value=report.CompletedAt;q.Parameters.Add("@inspected",SqlDbType.Int).Value=report.Overall.TotalInspected;q.Parameters.Add("@correct",SqlDbType.Int).Value=report.Overall.TotalCorrect;q.Parameters.Add("@wrong",SqlDbType.Int).Value=report.Overall.TotalWrong;q.Parameters.Add("@unanswered",SqlDbType.Int).Value=report.Overall.TotalUnanswered;        q.Parameters.Add("@accuracy",SqlDbType.Decimal).Value=Convert.ToDecimal(report.Overall.OverallAccuracy);q.Parameters.Add("@averageTime",SqlDbType.Decimal).Value=Convert.ToDecimal(report.Overall.OverallAvgTime);q.Parameters.Add("@verdict",SqlDbType.NVarChar,8).Value=verdict;q.ExecuteNonQuery();}
    void InsertTrial(StoredTrial trial,byte number)
    {
        using(var q=c.CreateCommand()){q.Transaction=t;q.CommandText="INSERT INTO dbo.AssessmentTrials(ReportId,TrialNumber,Correct,Wrong,Unanswered,Accuracy,AverageTime,TotalTime) VALUES(@id,@number,@correct,@wrong,@unanswered,@accuracy,@average,@total)";q.Parameters.Add("@id",SqlDbType.UniqueIdentifier).Value=reportId;q.Parameters.Add("@number",SqlDbType.TinyInt).Value=number;q.Parameters.Add("@correct",SqlDbType.Int).Value=trial.Correct;q.Parameters.Add("@wrong",SqlDbType.Int).Value=trial.Wrong;q.Parameters.Add("@unanswered",SqlDbType.Int).Value=trial.Unanswered;q.Parameters.Add("@accuracy",SqlDbType.Decimal).Value=Convert.ToDecimal(trial.Accuracy);q.Parameters.Add("@average",SqlDbType.Decimal).Value=Convert.ToDecimal(trial.AvgTime);q.Parameters.Add("@total",SqlDbType.Decimal).Value=Convert.ToDecimal(trial.TotalTime);q.ExecuteNonQuery();}
        foreach(var detail in trial.Details){using var q=c.CreateCommand();q.Transaction=t;q.CommandText="INSERT INTO dbo.AssessmentResponses(ReportId,TrialNumber,SampleId,SampleLabel,Expected,ReferenceNgDescription,Answer,OperatorNgDescription,Status,TimeTakenSec) VALUES(@id,@number,@sampleId,@label,@expected,@referenceDescription,@answer,@operatorDescription,@status,@time)";
            q.Parameters.Add("@id",SqlDbType.UniqueIdentifier).Value=reportId;q.Parameters.Add("@number",SqlDbType.TinyInt).Value=number;q.Parameters.Add("@sampleId",SqlDbType.Int).Value=detail.SampleId;q.Parameters.Add("@label",SqlDbType.NVarChar,100).Value=detail.SampleLabel;q.Parameters.Add("@expected",SqlDbType.NVarChar,2).Value=detail.Expected;q.Parameters.Add("@referenceDescription",SqlDbType.NVarChar,-1).Value=detail.RefNgDesc??string.Empty;q.Parameters.Add("@answer",SqlDbType.NVarChar,12).Value=detail.Answer;q.Parameters.Add("@operatorDescription",SqlDbType.NVarChar,-1).Value=detail.OpNgDesc??string.Empty;q.Parameters.Add("@status",SqlDbType.NVarChar,12).Value=detail.Status;q.Parameters.Add("@time",SqlDbType.Float).Value=detail.TimeTakenSec;q.ExecuteNonQuery();}
    }
    InsertTrial(report.Trial1,1);InsertTrial(report.Trial2,2);t.Commit();
}
List<AdminAccount> ReadAdminAccounts()
{
    lock(gate)
    {
        var accounts=Get<List<AdminAccount>>("admin-users");
        if(accounts is not null)return accounts;
        return new List<AdminAccount>();
    }
}
void MigrateLegacyStore()
{
    const string migrationId="legacy-json-store-to-relational-v1";
    using(var connection=new SqlConnection(cs))
    {
        connection.Open();using var command=connection.CreateCommand();
        command.CommandText="SELECT COUNT(*) FROM dbo.SchemaMigrations WHERE MigrationId=@id";command.Parameters.Add("@id",SqlDbType.NVarChar,100).Value=migrationId;
        if(Convert.ToInt32(command.ExecuteScalar())>0)return;
    }
    var legacy=new Dictionary<string,string>(StringComparer.Ordinal);
    using(var connection=new SqlConnection(cs))
    {
        connection.Open();using var command=connection.CreateCommand();
        command.CommandText="IF OBJECT_ID(N'dbo.GrrStore', N'U') IS NOT NULL SELECT [Key],[Value] FROM dbo.GrrStore";
        using var reader=command.ExecuteReader();while(reader.Read())legacy[reader.GetString(0)]=reader.GetString(1);
    }
    if(legacy.TryGetValue("admin-users",out var adminJson))
        Write("admin-users",JsonSerializer.Deserialize<List<AdminAccount>>(adminJson,json)??new List<AdminAccount>());
    else if(legacy.TryGetValue("admin",out var oldAdminJson))
    {
        var oldAdmin=JsonSerializer.Deserialize<Credentials>(oldAdminJson,json);
        if(oldAdmin is not null)Write("admin-users",new List<AdminAccount>{new(Guid.NewGuid().ToString("N"),oldAdmin.Username,oldAdmin.Password)});
    }
    if(legacy.TryGetValue("superadmin-user",out var superAdminJson))
    {
        var superAdmin=JsonSerializer.Deserialize<SuperAdminAccount>(superAdminJson,json);
        if(superAdmin is not null)Write("superadmin-user",superAdmin);
    }
    foreach(var entry in legacy.Where(entry=>entry.Key.StartsWith("report:",StringComparison.Ordinal)))
    {
        using var document=JsonDocument.Parse(entry.Value);var reportId=Guid.Parse(entry.Key.Substring("report:".Length));
        using var connection=new SqlConnection(cs);connection.Open();using var check=connection.CreateCommand();check.CommandText="SELECT COUNT(*) FROM dbo.Assessments WHERE ReportId=@id";check.Parameters.Add("@id",SqlDbType.UniqueIdentifier).Value=reportId;
        if(Convert.ToInt32(check.ExecuteScalar())==0)Write(entry.Key,document.RootElement.Clone());
    }
    using(var connection=new SqlConnection(cs))
    {
        connection.Open();using var transaction=connection.BeginTransaction();
        using(var command=connection.CreateCommand()){command.Transaction=transaction;command.CommandText="INSERT INTO dbo.SchemaMigrations(MigrationId,AppliedAt) VALUES(@id,@appliedAt)";command.Parameters.Add("@id",SqlDbType.NVarChar,100).Value=migrationId;command.Parameters.Add("@appliedAt",SqlDbType.DateTimeOffset).Value=DateTimeOffset.UtcNow;command.ExecuteNonQuery();}
        transaction.Commit();
    }
}
bool ValidImageData(string? imageData)
{
    if(string.IsNullOrWhiteSpace(imageData)||!imageData.StartsWith("data:image/",StringComparison.OrdinalIgnoreCase))return false;
    var comma=imageData.IndexOf(',');
    if(comma<0||!imageData[..comma].EndsWith(";base64",StringComparison.OrdinalIgnoreCase))return false;
    var header=imageData[..comma];
    if(!new[]{"image/jpeg","image/jpg","image/png","image/webp","image/gif"}.Any(type=>header.StartsWith("data:"+type+";",StringComparison.OrdinalIgnoreCase)))return false;
    try{return Convert.FromBase64String(imageData[(comma+1)..]).Length>0;}
    catch(FormatException){return false;}
}
bool ValidBank(Sample[]? samples) => samples is { Length: 30 } && !samples.Any(s=>s is null) && samples.Count(s=>s.Standard=="OK")==15 && samples.Count(s=>s.Standard=="NG")==15 && samples.All(s=>ValidImageData(s.ImageData));
Sample[] NormalizeBank(Sample[] samples) => samples.Select((s,i)=>s with {SampleId=i+1,Label=$"Sample #{i+1:00}"}).ToArray();
using(var c=new SqlConnection(cs)){c.Open(); using var q=c.CreateCommand(); q.CommandText="IF OBJECT_ID(N'dbo.Admins', N'U') IS NULL OR OBJECT_ID(N'dbo.Assessments', N'U') IS NULL THROW 50001, 'Run Database/Setup.sql to create the relational GRR tables first', 1;"; q.ExecuteNonQuery();}
MigrateLegacyStore();
var hasher=new PasswordHasher<string>();
var configuredSuperAdminUsername=builder.Configuration["SuperAdmin:Username"]?.Trim();
var configuredSuperAdminPassword=builder.Configuration["SuperAdmin:Password"];
if((configuredSuperAdminUsername is null)!=(configuredSuperAdminPassword is null))
    throw new InvalidOperationException("Configure both SuperAdmin:Username and SuperAdmin:Password.");
if(Get<SuperAdminAccount>("superadmin-user") is null&&configuredSuperAdminUsername is not null&&configuredSuperAdminPassword is not null)
{
    if(string.IsNullOrWhiteSpace(configuredSuperAdminUsername)||configuredSuperAdminUsername.Length>200||configuredSuperAdminPassword.Length<8)
        throw new InvalidOperationException("SuperAdmin username must be valid and password must contain at least 8 characters.");
    Write("superadmin-user",new SuperAdminAccount(Guid.NewGuid().ToString("N"),configuredSuperAdminUsername,hasher.HashPassword(configuredSuperAdminUsername,configuredSuperAdminPassword)));
}
app.UseDefaultFiles();
app.Use(async (context,next)=>{
    if(context.Request.Path.StartsWithSegments("/uploads/reference",StringComparison.OrdinalIgnoreCase))
    {
        context.Response.StatusCode=StatusCodes.Status404NotFound;
        return;
    }
    await next();
});
app.UseStaticFiles(); app.UseAuthentication();
app.UseAuthorization();
app.MapGet("/api/status",(HttpContext c,AdminTabSessionStore sessions)=>{var context=sessions.ResolveAssessmentContext(c.Request.Headers["X-Assessment-Owner"].ToString());var categoryName=context?.CategoryName;return new {configured=context is not null&&ValidBank(GetReferenceBank(context.AdminId,categoryName!)),categoryName};});
app.MapPost("/api/admin/login",(Credentials input,AdminTabSessionStore sessions,HttpContext c)=>{if(input.Password is null)return Results.Unauthorized();var account=ReadAdminAccounts().FirstOrDefault(a=>string.Equals(a.Username,input.Username,StringComparison.OrdinalIgnoreCase));if(account is null||hasher.VerifyHashedPassword(account.Username,account.PasswordHash,input.Password)==PasswordVerificationResult.Failed)return Results.Unauthorized();sessions.RevokeAssessmentContext(c.Request.Headers["X-Assessment-Owner"].ToString());return Results.Ok(new {id=account.Id,username=account.Username,token=sessions.Create(account)});});
app.MapPost("/api/admin/logout",(AdminLogoutInput input,HttpContext c,AdminTabSessionStore sessions)=>{sessions.Revoke(c.Request.Headers["X-Admin-Session"].ToString());if(!input.PreserveAssessmentContext)sessions.RevokeAssessmentContext(c.Request.Headers["X-Assessment-Owner"].ToString());return Results.Ok();});
app.MapPost("/api/superadmin/login",(Credentials input,AdminTabSessionStore sessions)=>{var account=Get<SuperAdminAccount>("superadmin-user");if(account is null)return Results.Text("SuperAdmin is not provisioned. Configure SuperAdmin credentials in user secrets or environment variables.",statusCode:StatusCodes.Status503ServiceUnavailable);if(input.Password is null||!string.Equals(input.Username?.Trim(),account.Username,StringComparison.OrdinalIgnoreCase)||hasher.VerifyHashedPassword(account.Username,account.PasswordHash,input.Password)==PasswordVerificationResult.Failed)return Results.Unauthorized();return Results.Ok(new {username=account.Username,token=sessions.CreateSuperAdmin(account)});});
app.MapPost("/api/superadmin/logout",(HttpContext c,AdminTabSessionStore sessions)=>{sessions.RevokeSuperAdmin(c.Request.Headers["X-SuperAdmin-Session"].ToString());return Results.Ok();}).RequireAuthorization("SuperAdminOnly");
app.MapPost("/api/superadmin/credentials",(SuperAdminCredentialsChange input,HttpContext c)=>{var superAdminId=c.User.FindFirstValue(ClaimTypes.NameIdentifier);SuperAdminAccount? updated=null;lock(gate){var account=Get<SuperAdminAccount>("superadmin-user");if(account is null||account.Id!=superAdminId||input.CurrentPassword is null||hasher.VerifyHashedPassword(account.Username,account.PasswordHash,input.CurrentPassword)==PasswordVerificationResult.Failed)return Results.Unauthorized();var username=input.Username?.Trim()??string.Empty;if(string.IsNullOrWhiteSpace(username)||username.Length>200||string.IsNullOrWhiteSpace(input.Password)||input.Password.Length<8)return Results.BadRequest("Username and a password of at least 8 characters are required");updated=account with {Username=username,PasswordHash=hasher.HashPassword(username,input.Password)};Write("superadmin-user",updated);}return Results.Ok(new {username=updated!.Username});}).RequireAuthorization("SuperAdminOnly");
app.MapPost("/api/admin/assessment-context",(AssessmentContextInput input,HttpContext c,AdminTabSessionStore sessions)=>{var adminId=GetAdminId(c);var categoryName=input.CategoryName?.Trim();if(string.IsNullOrWhiteSpace(categoryName)||!GetOwnedCategories(adminId).Contains(categoryName,StringComparer.OrdinalIgnoreCase))return Results.BadRequest("Select a valid assessment category");if(!ValidBank(GetReferenceBank(adminId,categoryName)))return Results.BadRequest($"Category '{categoryName}' must have 30 images with 15 OK and 15 NG before assessments can start");sessions.RevokeAssessmentContext(c.Request.Headers["X-Assessment-Owner"].ToString());return Results.Ok(new {token=sessions.CreateAssessmentContext(adminId,categoryName),categoryName});}).RequireAuthorization();
app.MapGet("/api/assessment-owner",(HttpContext c,AdminTabSessionStore sessions)=>{var context=sessions.ResolveAssessmentContext(c.Request.Headers["X-Assessment-Owner"].ToString());return context is null?Results.Unauthorized():Results.Ok(new {valid=true,categoryName=context.CategoryName??"Default"});});
app.MapGet("/api/assessment-issues",(HttpContext c,AdminTabSessionStore sessions)=>{var context=sessions.ResolveAssessmentContext(c.Request.Headers["X-Assessment-Owner"].ToString());return context is null?Results.Unauthorized():Results.Ok(GetCategoryIssueTypes(context.AdminId,context.CategoryName??"Default"));});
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
app.MapGet("/api/superadmin/admins",()=>ReadAdminAccounts().OrderBy(a=>a.Username,StringComparer.OrdinalIgnoreCase).Select(a=>new SuperAdminAdminView(a.Id,a.Username))).RequireAuthorization("SuperAdminOnly");
app.MapPost("/api/superadmin/admins",(AdminUserCreateInput input)=>{var username=input.Username?.Trim()??string.Empty;if(string.IsNullOrWhiteSpace(username)||username.Length>200||string.IsNullOrWhiteSpace(input.Password)||input.Password.Length<8)return Results.BadRequest("Username and a password of at least 8 characters are required");lock(gate){var accounts=ReadAdminAccounts();if(accounts.Any(a=>string.Equals(a.Username,username,StringComparison.OrdinalIgnoreCase)))return Results.Conflict("An admin with this username already exists");accounts.Add(new AdminAccount(Guid.NewGuid().ToString("N"),username,hasher.HashPassword(username,input.Password)));Write("admin-users",accounts);}return Results.Ok();}).RequireAuthorization("SuperAdminOnly");
app.MapPut("/api/superadmin/admins/{id}",(string id,AdminUserUpdateInput input)=>{var username=input.Username?.Trim()??string.Empty;if(string.IsNullOrWhiteSpace(username)||username.Length>200)return Results.BadRequest("A valid username is required");if(!string.IsNullOrEmpty(input.Password)&&input.Password.Length<8)return Results.BadRequest("Passwords must contain at least 8 characters");AdminAccount? updated=null;lock(gate){var accounts=ReadAdminAccounts();var index=accounts.FindIndex(a=>a.Id==id);if(index<0)return Results.NotFound();if(accounts.Any(a=>a.Id!=id&&string.Equals(a.Username,username,StringComparison.OrdinalIgnoreCase)))return Results.Conflict("An admin with this username already exists");updated=accounts[index] with {Username=username,PasswordHash=string.IsNullOrEmpty(input.Password)?accounts[index].PasswordHash:hasher.HashPassword(username,input.Password)};accounts[index]=updated;Write("admin-users",accounts);}return Results.Ok(new SuperAdminAdminView(updated!.Id,updated.Username));}).RequireAuthorization("SuperAdminOnly");
app.MapDelete("/api/superadmin/admins/{id}",(string id)=>{lock(gate){var accounts=ReadAdminAccounts();var index=accounts.FindIndex(a=>a.Id==id);if(index<0)return Results.NotFound();if(accounts.Count<=1)return Results.Conflict("At least one admin account must remain");accounts.RemoveAt(index);Write("admin-users",accounts);}return Results.Ok();}).RequireAuthorization("SuperAdminOnly");
app.MapGet("/api/admin/categories",(HttpContext c)=>Results.Ok(GetOwnedCategories(GetAdminId(c)))).RequireAuthorization();
app.MapPost("/api/admin/categories",(CategoryInput input,HttpContext c)=>{
    var adminId=GetAdminId(c);var categoryName=input.CategoryName?.Trim();
    if(string.IsNullOrWhiteSpace(categoryName)||categoryName.Length>100)return Results.BadRequest("Category name is required and must be 100 characters or fewer");
    if(string.Equals(categoryName,"Default",StringComparison.OrdinalIgnoreCase))return Results.BadRequest("Default is a reserved legacy name. Choose another category name.");
    using var connection=new SqlConnection(cs);connection.Open();using var transaction=connection.BeginTransaction(IsolationLevel.Serializable);
    using(var exists=connection.CreateCommand())
    {
        exists.Transaction=transaction;exists.CommandText="SELECT COUNT(*) FROM dbo.Categories WITH (UPDLOCK,HOLDLOCK) WHERE AdminId=@adminId AND Name=@name AND IsSystem=0";
        exists.Parameters.Add("@adminId",SqlDbType.NVarChar,32).Value=adminId;exists.Parameters.Add("@name",SqlDbType.NVarChar,100).Value=categoryName;
        if(Convert.ToInt32(exists.ExecuteScalar())>0){transaction.Rollback();return Results.Conflict("That category already exists");}
    }
    using(var insert=connection.CreateCommand())
    {
        insert.Transaction=transaction;insert.CommandText="INSERT INTO dbo.Categories(Name,IsSystem,AdminId) VALUES(@name,0,@adminId)";
        insert.Parameters.Add("@name",SqlDbType.NVarChar,100).Value=categoryName;insert.Parameters.Add("@adminId",SqlDbType.NVarChar,32).Value=adminId;insert.ExecuteNonQuery();
    }
    transaction.Commit();return Results.Ok(new {categoryName});
}).RequireAuthorization();
app.MapGet("/api/admin/category-issues",(string? categoryName,HttpContext c)=>{
    var name=categoryName?.Trim();if(string.IsNullOrWhiteSpace(name))return Results.BadRequest("Category name is required");
    var adminId=GetAdminId(c);using var connection=new SqlConnection(cs);connection.Open();
    if(FindOwnedCategoryId(connection,adminId,name) is null)return Results.NotFound("Category not found");
    return Results.Ok(ReadOwnedIssueTypes(connection,adminId,name));
}).RequireAuthorization();
app.MapPut("/api/admin/category-issues",(CategoryIssueTypesInput input,HttpContext c)=>{
    var name=input.CategoryName?.Trim();
    if(string.IsNullOrWhiteSpace(name)||input.IssueTypes is null)return Results.BadRequest("Category name and issue types are required");
    if(input.IssueTypes.Length>50)return Results.BadRequest("A category can have at most 50 issue types");
    var issueTypes=input.IssueTypes.Select(issueType=>issueType?.Trim()??string.Empty).ToArray();
    if(issueTypes.Any(string.IsNullOrWhiteSpace))return Results.BadRequest("Issue types cannot be empty");
    if(issueTypes.Any(issueType=>issueType.Length>120))return Results.BadRequest("Issue types must be 120 characters or fewer");
    if(issueTypes.Distinct(StringComparer.OrdinalIgnoreCase).Count()!=issueTypes.Length)return Results.BadRequest("Issue types must be unique");
    var adminId=GetAdminId(c);using var connection=new SqlConnection(cs);connection.Open();
    if(FindOwnedCategoryId(connection,adminId,name) is null)return Results.NotFound("Category not found");
    ReplaceOwnedIssueTypes(connection,adminId,name,issueTypes);
    return Results.Ok(issueTypes);
}).RequireAuthorization();
app.MapPut("/api/admin/categories",(CategoryRenameInput input,HttpContext c,AdminTabSessionStore sessions)=>{
    var adminId=GetAdminId(c);var currentName=input.CurrentCategoryName?.Trim();var newName=input.NewCategoryName?.Trim();
    if(string.IsNullOrWhiteSpace(currentName)||string.IsNullOrWhiteSpace(newName)||newName.Length>100)return Results.BadRequest("Current and new category names are required; names must be 100 characters or fewer");
    if(string.Equals(currentName,"Default",StringComparison.OrdinalIgnoreCase))return Results.Conflict("Default is a reserved legacy name and cannot be renamed.");
    if(string.Equals(newName,"Default",StringComparison.OrdinalIgnoreCase))return Results.BadRequest("Default is a reserved legacy name. Choose another category name.");
    lock(gate)
    {
        using var connection=new SqlConnection(cs);connection.Open();var categoryId=FindOwnedCategoryId(connection,adminId,currentName);
        if(categoryId is null)return Results.NotFound("Category not found");
        if(sessions.HasActiveAssessmentContextForCategory(adminId,currentName))return Results.Conflict("This category is locked for an assessment. Sign in again after that assessment finishes, then edit it.");
        using var command=connection.CreateCommand();command.CommandText="UPDATE dbo.Categories SET Name=@newName WHERE CategoryId=@id AND AdminId=@adminId AND IsSystem=0";
        command.Parameters.Add("@newName",SqlDbType.NVarChar,100).Value=newName;command.Parameters.Add("@id",SqlDbType.Int).Value=categoryId.Value;command.Parameters.Add("@adminId",SqlDbType.NVarChar,32).Value=adminId;
        try{if(command.ExecuteNonQuery()!=1)return Results.NotFound("Category not found");}
        catch(SqlException e) when(e.Number is 2601 or 2627){return Results.Conflict("That category already exists");}
    }
    return Results.Ok(new {categoryName=newName});
}).RequireAuthorization();
app.MapDelete("/api/admin/categories",(string? categoryName,HttpContext c,AdminTabSessionStore sessions)=>{
    var adminId=GetAdminId(c);var name=categoryName?.Trim();if(string.IsNullOrWhiteSpace(name))return Results.BadRequest("Category name is required");
    if(string.Equals(name,"Default",StringComparison.OrdinalIgnoreCase))return Results.Conflict("The built-in Default category cannot be deleted");
    lock(gate)
    {
        using var connection=new SqlConnection(cs);connection.Open();var categoryId=FindOwnedCategoryId(connection,adminId,name);
        if(categoryId is null)return Results.NotFound("Category not found");
        if(sessions.HasActiveAssessmentContextForCategory(adminId,name))return Results.Conflict("This category is locked for an assessment. Sign in again after that assessment finishes, then delete it.");
        using var command=connection.CreateCommand();command.CommandText="DELETE FROM dbo.Categories WHERE CategoryId=@id AND AdminId=@adminId AND IsSystem=0";
        command.Parameters.Add("@id",SqlDbType.Int).Value=categoryId.Value;command.Parameters.Add("@adminId",SqlDbType.NVarChar,32).Value=adminId;
        if(command.ExecuteNonQuery()!=1)return Results.NotFound("Category not found");
        var folder=Path.Combine(uploadRoot,Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(adminId))),categoryId.Value.ToString(CultureInfo.InvariantCulture));
        if(Directory.Exists(folder))Directory.Delete(folder,true);
    }
    return Results.Ok();
}).RequireAuthorization();
app.MapGet("/api/admin/category-bank",(string? categoryName,HttpContext c)=>{
    var adminId=GetAdminId(c);var name=categoryName?.Trim();if(string.IsNullOrWhiteSpace(name))return Results.BadRequest("Category name is required");
    using var connection=new SqlConnection(cs);connection.Open();if(FindOwnedCategoryId(connection,adminId,name) is null)return Results.NotFound("Category not found");
    return Results.Ok(ReadOwnedSamples(connection,adminId,name));
}).RequireAuthorization();
app.MapPut("/api/admin/category-bank",(CategoryBankInput input,HttpContext c)=>{
    var adminId=GetAdminId(c);var name=input.CategoryName?.Trim();if(string.IsNullOrWhiteSpace(name)||input.Samples is null)return Results.BadRequest("Category name and image bank are required");
    if(!ValidBank(input.Samples))return Results.BadRequest("30 valid images, 15 OK and 15 NG required");
    using var connection=new SqlConnection(cs);connection.Open();if(FindOwnedCategoryId(connection,adminId,name) is null)return Results.NotFound("Category not found");
    lock(gate)ReplaceOwnedSamples(connection,adminId,name,NormalizeBank(input.Samples));return Results.Ok();
}).RequireAuthorization();
app.MapGet("/api/samples",(HttpContext c,AdminTabSessionStore sessions)=>{
    var context=sessions.ResolveAssessmentContext(c.Request.Headers["X-Assessment-Owner"].ToString());if(context is null)return Results.Unauthorized();
    return Results.Ok(GetReferenceBank(context.AdminId,context.CategoryName??"Default").OrderBy(s=>s.Standard=="OK"?0:1).ThenBy(s=>s.SampleId).Select(s=>new {s.SampleId,s.Label,s.ImageData}));
});
app.MapPost("/api/assessments",(Assessment a,HttpContext c,AdminTabSessionStore sessions)=>{
    var context=sessions.ResolveAssessmentContext(c.Request.Headers["X-Assessment-Owner"].ToString());if(context is null)return Results.Unauthorized();
    var categoryName=context.CategoryName??"Default";
    lock(gate)
    {
        var masterReferenceImages=GetReferenceBank(context.AdminId,categoryName);
        if(!ValidBank(masterReferenceImages)||string.IsNullOrWhiteSpace(a.OperatorName)||a.OperatorName.Length>200||string.IsNullOrWhiteSpace(a.OperatorId)||a.OperatorId.Length>200||string.IsNullOrWhiteSpace(a.ConductedBy)||a.ConductedBy.Length>200||!Guid.TryParse(a.SessionId,out _))return Results.BadRequest("Operator name/ID and conducted-by name are required (maximum 200 characters); the category bank and session ID must be valid");
        if(Read("report:"+a.SessionId)!=null)return Results.Conflict();
        var map=masterReferenceImages.ToDictionary(s=>s.SampleId);
        bool Valid(Response[] r)=>r.Length==30&&r.Select(x=>x.SampleId).Distinct().Count()==30&&r.All(x=>map.ContainsKey(x.SampleId)&&new[]{"OK","NG","UNANSWERED"}.Contains(x.Answer)&&double.IsFinite(x.TimeTakenSec)&&x.TimeTakenSec>=0&&x.TimeTakenSec<=30);
        if(!Valid(a.Trial1Responses)||!Valid(a.Trial2Responses))return Results.BadRequest("Invalid responses");
        var t1=Score(a.Trial1Responses,map);var t2=Score(a.Trial2Responses,map);var correct=t1.Correct+t2.Correct;var accuracy=Math.Round(correct*100.0/60,1);var verdict=accuracy>=80?"PASS":"FAIL";
        var report=new {reportId=a.SessionId,adminId=context.AdminId,a.OperatorName,a.OperatorId,a.ConductedBy,categoryName,completedAt=DateTimeOffset.UtcNow,trial1=t1,trial2=t2,overall=new {totalInspected=60,totalCorrect=correct,totalWrong=t1.Wrong+t2.Wrong,totalUnanswered=t1.Unanswered+t2.Unanswered,overallAccuracy=accuracy,overallAvgTime=Math.Round((t1.TotalTime+t2.TotalTime)/60,1),verdict}};
        Write("report:"+a.SessionId,report);return Results.Ok(new {verdict,conductedBy=a.ConductedBy,categoryName});
    }
});
app.MapGet("/api/admin/reports",(HttpContext c)=>{var adminId=c.User.FindFirstValue(ClaimTypes.NameIdentifier);using var connection=new SqlConnection(cs);connection.Open();using var command=connection.CreateCommand();command.CommandText="SELECT ReportId FROM dbo.Assessments WHERE AdminId=@adminId ORDER BY CompletedAt DESC";command.Parameters.Add("@adminId",SqlDbType.NVarChar,32).Value=adminId!;using var reader=command.ExecuteReader();var ids=new List<Guid>();while(reader.Read())ids.Add(reader.GetGuid(0));reader.Close();return Results.Ok(ids.Select(id=>ReadReport(connection,id)!.Value).ToArray());}).RequireAuthorization();
app.MapGet("/api/superadmin/reports",()=>{using var connection=new SqlConnection(cs);connection.Open();using var command=connection.CreateCommand();command.CommandText="SELECT ReportId FROM dbo.Assessments ORDER BY CompletedAt DESC";using var reader=command.ExecuteReader();var ids=new List<Guid>();while(reader.Read())ids.Add(reader.GetGuid(0));reader.Close();return Results.Ok(ids.Select(id=>ReadReport(connection,id)!.Value).ToArray());}).RequireAuthorization("SuperAdminOnly");
app.MapDelete("/api/superadmin/reports/{id}",(string id)=>{if(!Guid.TryParse(id,out var reportId))return Results.BadRequest("Report ID must be a valid GUID");lock(gate){using var connection=new SqlConnection(cs);connection.Open();using var command=connection.CreateCommand();command.CommandText="DELETE FROM dbo.Assessments WHERE ReportId=@reportId";command.Parameters.Add("@reportId",SqlDbType.UniqueIdentifier).Value=reportId;if(command.ExecuteNonQuery()!=1)return Results.NotFound("Report not found");}return Results.Ok();}).RequireAuthorization("SuperAdminOnly");
app.MapDelete("/api/admin/reports",(HttpContext c)=>{var adminId=c.User.FindFirstValue(ClaimTypes.NameIdentifier);lock(gate){using var connection=new SqlConnection(cs);connection.Open();using var command=connection.CreateCommand();command.CommandText="DELETE FROM dbo.Assessments WHERE AdminId=@adminId";command.Parameters.Add("@adminId",SqlDbType.NVarChar,32).Value=adminId!;command.ExecuteNonQuery();}return Results.Ok();}).RequireAuthorization();
app.Run();
static Trial Score(Response[] responses,Dictionary<int,Sample> map){var details=responses.Select(r=>{var s=map[r.SampleId];return new Detail(r.SampleId,s.Label,s.Standard,s.Standard=="NG"?s.NgDescription:"",r.Answer,r.Answer=="NG"?r.NgDescription:"",r.Answer=="UNANSWERED"?"UNANSWERED":r.Answer==s.Standard?"CORRECT":"WRONG",r.TimeTakenSec);}).ToArray();int correct=details.Count(d=>d.Status=="CORRECT"),wrong=details.Count(d=>d.Status=="WRONG");double time=details.Sum(d=>d.TimeTakenSec);return new Trial(correct,wrong,30-correct-wrong,Math.Round(correct*100.0/30,1),Math.Round(time/30,1),Math.Round(time,1),details);}
record Credentials(string Username,string Password);
record Change(string CurrentPassword,string Username,string Password);
record AdminLogoutInput(bool PreserveAssessmentContext);
record AdminAccount(string Id,string Username,string PasswordHash);
record SuperAdminAccount(string Id,string Username,string PasswordHash);
record SuperAdminAdminView(string Id,string Username);
record AdminUserCreateInput(string Username,string Password);
record AdminUserUpdateInput(string Username,string? Password);
record SuperAdminCredentialsChange(string CurrentPassword,string Username,string Password);
record CategoryInput(string? CategoryName);
record CategoryRenameInput(string? CurrentCategoryName,string? NewCategoryName);
record CategoryBankInput(string? CategoryName,Sample[]? Samples);
record CategoryIssueTypesInput(string? CategoryName,string[]? IssueTypes);
record AssessmentContextInput(string? CategoryName);
record Sample(int SampleId,string Label,string ImageData,string Standard,string NgDescription);
record Response(int SampleId,string Answer,string NgDescription,double TimeTakenSec);
record Assessment(string SessionId,string OperatorName,string OperatorId,string ConductedBy,Response[] Trial1Responses,Response[] Trial2Responses);
record Detail(int SampleId,string SampleLabel,string Expected,string RefNgDesc,string Answer,string OpNgDesc,string Status,double TimeTakenSec);
record Trial(int Correct,int Wrong,int Unanswered,double Accuracy,double AvgTime,double TotalTime,Detail[] Details);
record StoredReport(string ReportId,string? AdminId,string? OperatorName,string? OperatorId,string? ConductedBy,string? CategoryName,DateTimeOffset CompletedAt,StoredTrial Trial1,StoredTrial Trial2,StoredOverall Overall);
record StoredTrial(int Correct,int Wrong,int Unanswered,double Accuracy,double AvgTime,double TotalTime,Detail[] Details);
record StoredOverall(int TotalInspected,int TotalCorrect,int TotalWrong,int TotalUnanswered,double OverallAccuracy,double OverallAvgTime,string? Verdict);
record AdminAssessmentContext(string AdminId,string? CategoryName,DateTimeOffset ExpiresAt);

sealed class AdminTabSessionStore(string connectionString)
{
    public string CreateSuperAdmin(SuperAdminAccount account)
    {
        var token=CreateToken();
        Execute("INSERT INTO dbo.SuperAdminSessions(TokenHash,SuperAdminId,ExpiresAt) VALUES(@hash,@id,@expires)",SuperAdminHash(token),account.Id,DateTimeOffset.UtcNow.AddHours(8));
        return token;
    }

    public SuperAdminAccount? AuthenticateSuperAdmin(string token)
    {
        if(string.IsNullOrWhiteSpace(token))return null;
        using var connection=new SqlConnection(connectionString);connection.Open();using var command=connection.CreateCommand();
        command.CommandText="SELECT a.SuperAdminId,a.Username,a.PasswordHash,s.ExpiresAt FROM dbo.SuperAdminSessions s JOIN dbo.SuperAdmins a ON a.SuperAdminId=s.SuperAdminId WHERE s.TokenHash=@hash";
        command.Parameters.Add("@hash",SqlDbType.Char,64).Value=SuperAdminHash(token);using var reader=command.ExecuteReader();
        if(!reader.Read())return null;var account=new SuperAdminAccount(reader.GetString(0),reader.GetString(1),reader.GetString(2));var expires=reader.GetDateTimeOffset(3);reader.Close();
        if(expires<=DateTimeOffset.UtcNow){RevokeSuperAdmin(token);return null;}return account;
    }

    public void RevokeSuperAdmin(string token)
    {
        if(!string.IsNullOrWhiteSpace(token))Execute("DELETE FROM dbo.SuperAdminSessions WHERE TokenHash=@hash",SuperAdminHash(token));
    }

    public string Create(AdminAccount account)
    {
        var token=CreateToken();
        Execute("INSERT INTO dbo.AdminSessions(TokenHash,AdminId,ExpiresAt) VALUES(@hash,@id,@expires)",TokenHash(token),account.Id,DateTimeOffset.UtcNow.AddHours(8));
        return token;
    }

    public string CreateAssessmentContext(string adminId,string categoryName)
    {
        var token=CreateToken();
        using var connection=new SqlConnection(connectionString);connection.Open();using var command=connection.CreateCommand();
        command.CommandText="INSERT INTO dbo.AssessmentOwnerSessions(TokenHash,AdminId,CategoryId,ExpiresAt) SELECT @hash,@adminId,CategoryId,@expires FROM dbo.Categories WHERE AdminId=@adminId AND Name=@categoryName AND IsSystem=0";
        command.Parameters.Add("@hash",SqlDbType.Char,64).Value=TokenHash(token);command.Parameters.Add("@adminId",SqlDbType.NVarChar,32).Value=adminId;command.Parameters.Add("@expires",SqlDbType.DateTimeOffset).Value=DateTimeOffset.UtcNow.AddHours(8);command.Parameters.Add("@categoryName",SqlDbType.NVarChar,100).Value=categoryName;
        if(command.ExecuteNonQuery()!=1)throw new InvalidOperationException("Assessment category does not exist.");
        return token;
    }

    public AdminAssessmentContext? ResolveAssessmentContext(string token)
    {
        if(string.IsNullOrWhiteSpace(token))return null;
        using var connection=new SqlConnection(connectionString);connection.Open();using var command=connection.CreateCommand();
        command.CommandText="SELECT s.AdminId,c.Name,s.ExpiresAt FROM dbo.AssessmentOwnerSessions s JOIN dbo.Categories c ON c.CategoryId=s.CategoryId AND c.AdminId=s.AdminId WHERE s.TokenHash=@hash";
        command.Parameters.Add("@hash",SqlDbType.Char,64).Value=TokenHash(token);using var reader=command.ExecuteReader();
        if(!reader.Read())return null;var context=new AdminAssessmentContext(reader.GetString(0),reader.GetString(1),reader.GetDateTimeOffset(2));reader.Close();
        if(context.ExpiresAt<=DateTimeOffset.UtcNow){RevokeAssessmentContext(token);return null;}return context;
    }

    public bool HasActiveAssessmentContextForCategory(string adminId,string categoryName)
    {
        using var connection=new SqlConnection(connectionString);
        connection.Open();
        using var command=connection.CreateCommand();
        command.CommandText="SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.AssessmentOwnerSessions s JOIN dbo.Categories c ON c.CategoryId=s.CategoryId AND c.AdminId=s.AdminId WHERE s.AdminId=@adminId AND c.Name=@name AND s.ExpiresAt>@now) THEN 1 ELSE 0 END";
        command.Parameters.Add("@adminId",SqlDbType.NVarChar,32).Value=adminId;command.Parameters.Add("@name",SqlDbType.NVarChar,100).Value=categoryName;command.Parameters.Add("@now",SqlDbType.DateTimeOffset).Value=DateTimeOffset.UtcNow;
        return Convert.ToInt32(command.ExecuteScalar())==1;
    }

    public AdminAccount? Authenticate(string token)
    {
        if(string.IsNullOrWhiteSpace(token))return null;
        using var connection=new SqlConnection(connectionString);connection.Open();using var command=connection.CreateCommand();
        command.CommandText="SELECT a.AdminId,a.Username,a.PasswordHash,s.ExpiresAt FROM dbo.AdminSessions s JOIN dbo.Admins a ON a.AdminId=s.AdminId WHERE s.TokenHash=@hash";
        command.Parameters.Add("@hash",SqlDbType.Char,64).Value=TokenHash(token);using var reader=command.ExecuteReader();
        if(!reader.Read())return null;var account=new AdminAccount(reader.GetString(0),reader.GetString(1),reader.GetString(2));var expires=reader.GetDateTimeOffset(3);reader.Close();
        if(expires<=DateTimeOffset.UtcNow){Revoke(token);return null;}return account;
    }

    public void Revoke(string token)
    {
        if(!string.IsNullOrWhiteSpace(token))Execute("DELETE FROM dbo.AdminSessions WHERE TokenHash=@hash",TokenHash(token));
    }

    public void RevokeAssessmentContext(string token)
    {
        if(!string.IsNullOrWhiteSpace(token))Execute("DELETE FROM dbo.AssessmentOwnerSessions WHERE TokenHash=@hash",TokenHash(token));
    }

    private void Execute(string sql,string hash,string id,DateTimeOffset expires)
    {
        using var connection=new SqlConnection(connectionString);connection.Open();using var command=connection.CreateCommand();command.CommandText=sql;
        command.Parameters.Add("@hash",SqlDbType.Char,64).Value=hash;command.Parameters.Add("@id",SqlDbType.NVarChar,32).Value=id;command.Parameters.Add("@expires",SqlDbType.DateTimeOffset).Value=expires;command.ExecuteNonQuery();
    }
    private void Execute(string sql,string hash)
    {
        using var connection=new SqlConnection(connectionString);connection.Open();using var command=connection.CreateCommand();command.CommandText=sql;command.Parameters.Add("@hash",SqlDbType.Char,64).Value=hash;command.ExecuteNonQuery();
    }

    private static string CreateToken()=>Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+','-').Replace('/','_');
    private static string TokenHash(string token)=>Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token)));
    private static string SuperAdminHash(string token)=>TokenHash(token);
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

sealed class SuperAdminAuthenticationHandler(
    IOptionsMonitor<AuthenticationSchemeOptions> options,
    ILoggerFactory logger,
    UrlEncoder encoder,
    AdminTabSessionStore sessions)
    : AuthenticationHandler<AuthenticationSchemeOptions>(options,logger,encoder)
{
    protected override Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        var token=Request.Headers["X-SuperAdmin-Session"].ToString();
        if(string.IsNullOrWhiteSpace(token))return Task.FromResult(AuthenticateResult.NoResult());
        var account=sessions.AuthenticateSuperAdmin(token);
        if(account is null)return Task.FromResult(AuthenticateResult.Fail("Invalid or expired SuperAdmin session"));
        var claims=new[]{new Claim(ClaimTypes.NameIdentifier,account.Id),new Claim(ClaimTypes.Name,account.Username),new Claim(ClaimTypes.Role,"SuperAdmin")};
        var ticket=new AuthenticationTicket(new ClaimsPrincipal(new ClaimsIdentity(claims,Scheme.Name)),Scheme.Name);
        return Task.FromResult(AuthenticateResult.Success(ticket));
    }
}
