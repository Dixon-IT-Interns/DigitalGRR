USE [GRR];
GO

SET XACT_ABORT ON;
BEGIN TRANSACTION;

IF COL_LENGTH(N'dbo.Categories', N'AdminId') IS NULL
BEGIN
    -- Existing categories intentionally remain unowned until ownership is confirmed.
    ALTER TABLE dbo.Categories ADD AdminId NVARCHAR(32) NULL;
END;
GO

DECLARE @indexName SYSNAME;
DECLARE @dropSql NVARCHAR(MAX);
DECLARE category_name_indexes CURSOR LOCAL FAST_FORWARD FOR
    SELECT i.name
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID(N'dbo.Categories')
      AND i.is_unique = 1
      AND i.is_primary_key = 0
      AND i.name IS NOT NULL
      AND (
          SELECT COUNT(*)
          FROM sys.index_columns ic
          WHERE ic.object_id = i.object_id
            AND ic.index_id = i.index_id
            AND ic.is_included_column = 0
      ) = 1
      AND EXISTS (
          SELECT 1
          FROM sys.index_columns ic
          JOIN sys.columns c
            ON c.object_id = ic.object_id
           AND c.column_id = ic.column_id
          WHERE ic.object_id = i.object_id
            AND ic.index_id = i.index_id
            AND ic.is_included_column = 0
            AND c.name = N'Name'
      );

OPEN category_name_indexes;
FETCH NEXT FROM category_name_indexes INTO @indexName;
WHILE @@FETCH_STATUS = 0
BEGIN
    IF EXISTS (
        SELECT 1 FROM sys.key_constraints
        WHERE parent_object_id = OBJECT_ID(N'dbo.Categories')
          AND unique_index_id = INDEXPROPERTY(OBJECT_ID(N'dbo.Categories'), @indexName, 'IndexID')
    )
        SET @dropSql = N'ALTER TABLE dbo.Categories DROP CONSTRAINT ' + QUOTENAME(@indexName);
    ELSE
        SET @dropSql = N'DROP INDEX ' + QUOTENAME(@indexName) + N' ON dbo.Categories';
    EXEC sys.sp_executesql @dropSql;
    FETCH NEXT FROM category_name_indexes INTO @indexName;
END;
CLOSE category_name_indexes;
DEALLOCATE category_name_indexes;

IF NOT EXISTS (
    SELECT 1 FROM sys.foreign_keys
    WHERE name = N'FK_Categories_Admins'
      AND parent_object_id = OBJECT_ID(N'dbo.Categories')
)
    ALTER TABLE dbo.Categories ADD CONSTRAINT FK_Categories_Admins
        FOREIGN KEY (AdminId) REFERENCES dbo.Admins(AdminId);

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE object_id = OBJECT_ID(N'dbo.Categories')
      AND name = N'UX_Categories_AdminId_Name'
)
    CREATE UNIQUE INDEX UX_Categories_AdminId_Name
        ON dbo.Categories(AdminId, Name)
        WHERE AdminId IS NOT NULL;

COMMIT TRANSACTION;
GO
