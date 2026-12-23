IF DB_ID(N'GRR') IS NULL
    CREATE DATABASE [GRR];
GO
USE [GRR];
GO

IF OBJECT_ID(N'dbo.Admins', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.Admins (
        AdminId NVARCHAR(32) NOT NULL PRIMARY KEY,
        Username NVARCHAR(200) COLLATE Latin1_General_100_CI_AS NOT NULL UNIQUE,
        PasswordHash NVARCHAR(500) NOT NULL
    );
END;
GO

IF OBJECT_ID(N'dbo.SuperAdmins', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.SuperAdmins (
        SuperAdminId NVARCHAR(32) NOT NULL PRIMARY KEY,
        Username NVARCHAR(200) COLLATE Latin1_General_100_CI_AS NOT NULL UNIQUE,
        PasswordHash NVARCHAR(500) NOT NULL
    );
END;
GO

IF OBJECT_ID(N'dbo.Categories', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.Categories (
        CategoryId INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        Name NVARCHAR(100) COLLATE Latin1_General_100_CI_AS NOT NULL,
        IsSystem BIT NOT NULL CONSTRAINT DF_Categories_IsSystem DEFAULT (0),
        AdminId NVARCHAR(32) NULL,
        CONSTRAINT FK_Categories_Admins FOREIGN KEY (AdminId)
            REFERENCES dbo.Admins(AdminId)
    );
END;
GO

IF COL_LENGTH(N'dbo.Categories', N'AdminId') IS NULL
    ALTER TABLE dbo.Categories ADD AdminId NVARCHAR(32) NULL;
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.foreign_keys
    WHERE name = N'FK_Categories_Admins' AND parent_object_id = OBJECT_ID(N'dbo.Categories')
)
    ALTER TABLE dbo.Categories ADD CONSTRAINT FK_Categories_Admins FOREIGN KEY (AdminId)
        REFERENCES dbo.Admins(AdminId);
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE object_id = OBJECT_ID(N'dbo.Categories') AND name = N'UX_Categories_AdminId_Name'
)
    CREATE UNIQUE INDEX UX_Categories_AdminId_Name
        ON dbo.Categories(AdminId, Name)
        WHERE AdminId IS NOT NULL;
GO

IF OBJECT_ID(N'dbo.CategorySamples', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.CategorySamples (
        CategoryId INT NOT NULL,
        SampleId INT NOT NULL,
        Label NVARCHAR(100) NOT NULL,
        ImageData NVARCHAR(MAX) NOT NULL,
        Standard NVARCHAR(2) NOT NULL,
        NgDescription NVARCHAR(MAX) NOT NULL,
        CONSTRAINT PK_CategorySamples PRIMARY KEY (CategoryId, SampleId),
        CONSTRAINT FK_CategorySamples_Categories FOREIGN KEY (CategoryId)
            REFERENCES dbo.Categories(CategoryId) ON DELETE CASCADE,
        CONSTRAINT CK_CategorySamples_Standard CHECK (Standard IN (N'OK', N'NG'))
    );
END;
GO

IF OBJECT_ID(N'dbo.CategoryIssueTypes', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.CategoryIssueTypes (
        CategoryId INT NOT NULL,
        IssueType NVARCHAR(120) COLLATE Latin1_General_100_CI_AS NOT NULL,
        CONSTRAINT PK_CategoryIssueTypes PRIMARY KEY (CategoryId, IssueType),
        CONSTRAINT FK_CategoryIssueTypes_Categories FOREIGN KEY (CategoryId)
            REFERENCES dbo.Categories(CategoryId) ON DELETE CASCADE
    );
END;
GO

IF OBJECT_ID(N'dbo.AdminSessions', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.AdminSessions (
        TokenHash CHAR(64) NOT NULL PRIMARY KEY,
        AdminId NVARCHAR(32) NOT NULL,
        ExpiresAt DATETIMEOFFSET NOT NULL,
        CONSTRAINT FK_AdminSessions_Admins FOREIGN KEY (AdminId)
            REFERENCES dbo.Admins(AdminId) ON DELETE CASCADE
    );
    CREATE INDEX IX_AdminSessions_ExpiresAt ON dbo.AdminSessions(ExpiresAt);
END;
GO

IF OBJECT_ID(N'dbo.SuperAdminSessions', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.SuperAdminSessions (
        TokenHash CHAR(64) NOT NULL PRIMARY KEY,
        SuperAdminId NVARCHAR(32) NOT NULL,
        ExpiresAt DATETIMEOFFSET NOT NULL,
        CONSTRAINT FK_SuperAdminSessions_SuperAdmins FOREIGN KEY (SuperAdminId)
            REFERENCES dbo.SuperAdmins(SuperAdminId) ON DELETE CASCADE
    );
    CREATE INDEX IX_SuperAdminSessions_ExpiresAt ON dbo.SuperAdminSessions(ExpiresAt);
END;
GO

IF OBJECT_ID(N'dbo.AssessmentOwnerSessions', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.AssessmentOwnerSessions (
        TokenHash CHAR(64) NOT NULL PRIMARY KEY,
        AdminId NVARCHAR(32) NOT NULL,
        CategoryId INT NOT NULL,
        ExpiresAt DATETIMEOFFSET NOT NULL,
        CONSTRAINT FK_AssessmentOwnerSessions_Admins FOREIGN KEY (AdminId)
            REFERENCES dbo.Admins(AdminId) ON DELETE CASCADE,
        CONSTRAINT FK_AssessmentOwnerSessions_Categories FOREIGN KEY (CategoryId)
            REFERENCES dbo.Categories(CategoryId) ON DELETE CASCADE
    );
    CREATE INDEX IX_AssessmentOwnerSessions_CategoryExpires
        ON dbo.AssessmentOwnerSessions(CategoryId, ExpiresAt);
END;
GO

IF OBJECT_ID(N'dbo.Assessments', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.Assessments (
        ReportId UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        AdminId NVARCHAR(32) NULL,
        OperatorName NVARCHAR(200) NOT NULL,
        OperatorId NVARCHAR(200) NOT NULL,
        ConductedBy NVARCHAR(200) NOT NULL,
        CategoryName NVARCHAR(100) NOT NULL,
        CompletedAt DATETIMEOFFSET NOT NULL,
        TotalInspected INT NOT NULL,
        TotalCorrect INT NOT NULL,
        TotalWrong INT NOT NULL,
        TotalUnanswered INT NOT NULL,
        OverallAccuracy DECIMAL(5,1) NOT NULL,
        OverallAvgTime DECIMAL(10,1) NOT NULL,
        Verdict NVARCHAR(8) NOT NULL,
        CONSTRAINT FK_Assessments_Admins FOREIGN KEY (AdminId)
            REFERENCES dbo.Admins(AdminId) ON DELETE SET NULL
    );
    CREATE INDEX IX_Assessments_AdminCompletedAt
        ON dbo.Assessments(AdminId, CompletedAt DESC);
    CREATE INDEX IX_Assessments_OperatorId ON dbo.Assessments(OperatorId);
END;
GO

IF OBJECT_ID(N'dbo.AssessmentTrials', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.AssessmentTrials (
        ReportId UNIQUEIDENTIFIER NOT NULL,
        TrialNumber TINYINT NOT NULL,
        Correct INT NOT NULL,
        Wrong INT NOT NULL,
        Unanswered INT NOT NULL,
        Accuracy DECIMAL(5,1) NOT NULL,
        AverageTime DECIMAL(10,1) NOT NULL,
        TotalTime DECIMAL(10,1) NOT NULL,
        CONSTRAINT PK_AssessmentTrials PRIMARY KEY (ReportId, TrialNumber),
        CONSTRAINT FK_AssessmentTrials_Assessments FOREIGN KEY (ReportId)
            REFERENCES dbo.Assessments(ReportId) ON DELETE CASCADE,
        CONSTRAINT CK_AssessmentTrials_TrialNumber CHECK (TrialNumber IN (1, 2))
    );
END;
GO

IF OBJECT_ID(N'dbo.AssessmentResponses', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.AssessmentResponses (
        ReportId UNIQUEIDENTIFIER NOT NULL,
        TrialNumber TINYINT NOT NULL,
        SampleId INT NOT NULL,
        SampleLabel NVARCHAR(100) NOT NULL,
        Expected NVARCHAR(2) NOT NULL,
        ReferenceNgDescription NVARCHAR(MAX) NOT NULL,
        Answer NVARCHAR(12) NOT NULL,
        OperatorNgDescription NVARCHAR(MAX) NOT NULL,
        Status NVARCHAR(12) NOT NULL,
        TimeTakenSec FLOAT NOT NULL,
        CONSTRAINT PK_AssessmentResponses PRIMARY KEY (ReportId, TrialNumber, SampleId),
        CONSTRAINT FK_AssessmentResponses_Trials FOREIGN KEY (ReportId, TrialNumber)
            REFERENCES dbo.AssessmentTrials(ReportId, TrialNumber) ON DELETE CASCADE
    );
END;
GO

IF OBJECT_ID(N'dbo.SchemaMigrations', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.SchemaMigrations (
        MigrationId NVARCHAR(100) NOT NULL PRIMARY KEY,
        AppliedAt DATETIMEOFFSET NOT NULL
    );
END;
GO

IF NOT EXISTS (SELECT 1 FROM dbo.Categories WHERE Name = N'Default')
    INSERT INTO dbo.Categories (Name, IsSystem) VALUES (N'Default', 1);
GO

-- Remove only empty remnants from the retired Project/Model feature.
IF OBJECT_ID(N'dbo.ModelSamples', N'U') IS NOT NULL
    EXEC(N'IF NOT EXISTS (SELECT 1 FROM dbo.ModelSamples) DROP TABLE dbo.ModelSamples;');
IF OBJECT_ID(N'dbo.Projects', N'U') IS NOT NULL
    EXEC(N'IF NOT EXISTS (SELECT 1 FROM dbo.Projects) DROP TABLE dbo.Projects;');
IF OBJECT_ID(N'dbo.Models', N'U') IS NOT NULL
    EXEC(N'IF NOT EXISTS (SELECT 1 FROM dbo.Models) DROP TABLE dbo.Models;');
GO
