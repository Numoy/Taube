# Connect and run your first query

## Connect to PostgreSQL

Choose **Add PostgreSQL connection** in the Getting Started window, or open **Data Sources** from the Database Explorer. In **General**, enter the host, port, database and user. Add the database password or choose a supported credential source. If your server uses a bastion, configure the tunnel in **SSH/SSL**. Choose **Connect** when the settings are ready. [Connection settings](CONNECTORS.md) · [Credentials](PASSWORD_MANAGERS.md)

For a saved data source, expand it in the explorer to browse its schemas and tables. A console also connects when you run SQL against its selected source. Check the source name above the editor when several databases are open.

## Check the connection

Open a query console for the source and enter this SQL.

```sql
SELECT current_database(), current_user;
```

Press **⌘ Return** or click **Run**. The result in **Services** identifies the database and role for this session. With text selected, Run executes the selection. With several statements, the control above the editor shows the current execution scope. [SQL editor](SQL_INTELLIGENCE.md)

You can open the Getting Started window again from **Help → Getting Started**. Local AI is optional and its models download separately. [AI workspace](AI_WORKSPACE.md)

## Report a problem

Include the BirdSQL version from **About BirdSQL** and a minimal example using invented data. **Help → Support Diagnostics** previews the report before you save it. It includes build and platform details, the credential-storage mode and local model status. You choose where to save the report and whether to share it.

Use the private reporting channel for security issues. [Contributing](../CONTRIBUTING.md) · [Security policy](../SECURITY.md)
