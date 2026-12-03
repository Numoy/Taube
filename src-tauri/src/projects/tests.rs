use super::*;
use serde_json::json;

mod creation;
mod documents;
mod imports;
mod schema_cache;
mod workspace;

fn profile(id: &str) -> ImportedSource {
    serde_json::from_value(json!({
        "id": id,
        "config": {
            "name": "Development", "host": "localhost", "port": 5432,
            "database": "development", "user": "developer", "password": "db-secret",
            "tls": "prefer",
            "ssh": {
                "enabled": true, "host": "bastion.invalid", "port": 22,
                "user": "developer", "auth": "key", "privateKey": "/test/key",
                "password": "ssh-secret", "passphrase": "key-secret",
                "agentSocketPath": "/test/agent", "hostKeyFingerprint": "SHA256:test"
            }
        },
        "sourcePath": "/test/.idea/dataSources.xml", "sourceId": "source-uuid",
        "warnings": [], "requiresPassword": false
    }))
    .unwrap()
}

fn imported_project(id: &str, name: &str) -> ProjectWorkspace {
    let mut project = default_workspace(vec![profile("imported-source")])
        .projects
        .remove(0);
    project.id = id.into();
    project.name = name.into();
    project.tabs.clear();
    project.active_tab_id.clear();
    project
}
