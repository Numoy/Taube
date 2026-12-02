use super::Attribute;
use super::{GridColumn, GridFilter, GridSort, SNAPSHOT_BYTES, Snapshot, token};
use crate::database::AppError;
use serde_json::Value;
use std::collections::{BTreeSet, VecDeque};

const SNAPSHOT_LIMIT: usize = 8;

const RETAINED_LIMIT: usize = 128;
const RETAINED_BYTES: usize = 128 * 1024 * 1024;

#[derive(Default)]
pub(crate) struct GridCache {
    snapshots: VecDeque<Snapshot>,
    pages: VecDeque<Snapshot>,
    retained: BTreeSet<String>,
    pub pending: bool,
    exports: VecDeque<(String, crate::result_export::ExportQuery)>,
}

impl GridCache {
    pub fn clear(&mut self) {
        self.exports.clear();
        self.pages.clear();
        self.retained.clear();
        self.clear_edits();
    }

    pub fn remember_export(
        &mut self,
        query: crate::result_export::ExportQuery,
    ) -> Result<String, AppError> {
        let size = query.memory_size();
        if size > 16 * 1024 * 1024 {
            return Err(AppError::message(
                "The query is too large to retain an export recipe.",
            ));
        }
        let id = token()?;
        while self.exports.len() >= 128
            || self
                .exports
                .iter()
                .map(|(_, query)| query.memory_size())
                .sum::<usize>()
                + size
                > 16 * 1024 * 1024
        {
            self.exports.pop_front();
        }
        self.exports.push_back((id.clone(), query));
        Ok(id)
    }

    pub fn export_query(&self, id: &str) -> Result<crate::result_export::ExportQuery, AppError> {
        self.exports.iter().find(|(token, _)| token == id).map(|(_, query)| query.clone()).ok_or_else(|| AppError::message("This export session expired. Execute the query again before exporting all rows."))
    }

    pub fn clear_edits(&mut self) {
        self.snapshots.clear();
        self.pending = false;
    }

    pub fn page(&self, token: &str) -> Result<Snapshot, AppError> {
        self.pages
            .iter()
            .find(|snapshot| {
                snapshot
                    .page
                    .as_ref()
                    .is_some_and(|page| page.token == token)
            })
            .cloned()
            .ok_or_else(|| {
                AppError::message("This result's paging session has expired. Open the table again.")
            })
    }

    pub fn get(&self, token: &str) -> Result<Snapshot, AppError> {
        self.snapshots
            .iter()
            .find(|snapshot| snapshot.descriptor.token == token)
            .cloned()
            .ok_or_else(|| AppError::message("This result is no longer editable. Refresh the result before submitting changes."))
    }

    pub fn result(&self, id: &str) -> Result<Snapshot, AppError> {
        self.pages
            .iter()
            .find(|snapshot| snapshot.descriptor.result_id == id)
            .cloned()
            .ok_or_else(|| {
                AppError::message(
                    "This result's database session has expired. Execute its query again.",
                )
            })
    }

    pub fn manage(&mut self, retain: Vec<String>, release: Vec<String>) -> Result<(), AppError> {
        if retain.len() > RETAINED_LIMIT
            || release.len() > 4096
            || retain.iter().chain(&release).any(|id| id.len() > 128)
        {
            return Err(AppError::message(
                "Too many retained results. Close some results before continuing.",
            ));
        }
        if retain.iter().any(|id| release.contains(id)) {
            return Err(AppError::message(
                "A result cannot be retained and released in the same operation.",
            ));
        }
        let mut retained = self.retained.clone();
        for id in &release {
            retained.remove(id);
        }
        for id in retain {
            self.result(&id)?;
            retained.insert(id);
        }
        if retained.len() > RETAINED_LIMIT || self.retained_size(&retained, None) > RETAINED_BYTES {
            return Err(AppError::message(
                "Retained results exceed the 128-result or 128 MiB limit. Close a result or choose a smaller page before continuing.",
            ));
        }
        self.retained = retained;
        self.snapshots
            .retain(|snapshot| !release.contains(&snapshot.descriptor.result_id));
        self.pages
            .retain(|snapshot| !release.contains(&snapshot.descriptor.result_id));
        self.prune();
        Ok(())
    }

    fn retained_size(&self, retained: &BTreeSet<String>, excluding: Option<&str>) -> usize {
        self.snapshots
            .iter()
            .chain(&self.pages)
            .filter(|entry| {
                retained.contains(&entry.descriptor.result_id)
                    && excluding != Some(entry.descriptor.result_id.as_str())
            })
            .map(snapshot_size)
            .sum()
    }

    pub fn check_insert(&self, snapshot: &Snapshot) -> Result<(), AppError> {
        if !self.retained.contains(&snapshot.descriptor.result_id)
            && snapshot_size(snapshot) + metadata_size(snapshot) > SNAPSHOT_BYTES
        {
            return Err(AppError::message(
                "This result exceeds the 32 MiB editing-cache limit. Choose a smaller page or select fewer rows or columns.",
            ));
        }
        if self.retained.contains(&snapshot.descriptor.result_id)
            && snapshot_size(snapshot)
                + metadata_size(snapshot)
                + self.retained_size(&self.retained, Some(&snapshot.descriptor.result_id))
                > RETAINED_BYTES
        {
            return Err(AppError::message(
                "This page would exceed the 128 MiB retained-result limit. Close another retained result or choose a smaller page.",
            ));
        }
        Ok(())
    }

    pub fn insert(&mut self, snapshot: Snapshot) {
        self.pages
            .retain(|entry| entry.descriptor.result_id != snapshot.descriptor.result_id);
        self.snapshots
            .retain(|entry| entry.descriptor.result_id != snapshot.descriptor.result_id);
        let mut browse = snapshot.clone();
        browse.rows = Vec::new();
        self.pages.push_back(browse);
        self.snapshots.push_back(snapshot);
        self.prune();
    }

    fn prune(&mut self) {
        loop {
            let unretained = self
                .pages
                .iter()
                .filter(|entry| !self.retained.contains(&entry.descriptor.result_id));
            let count = unretained.clone().count();
            if count <= SNAPSHOT_LIMIT
                && (count <= 1 || unretained.map(snapshot_size).sum::<usize>() <= SNAPSHOT_BYTES)
            {
                break;
            }
            if let Some(index) = self
                .pages
                .iter()
                .position(|entry| !self.retained.contains(&entry.descriptor.result_id))
            {
                self.pages.remove(index);
            } else {
                break;
            }
        }
        while self
            .snapshots
            .iter()
            .chain(&self.pages)
            .filter(|entry| !self.retained.contains(&entry.descriptor.result_id))
            .map(snapshot_size)
            .sum::<usize>()
            > SNAPSHOT_BYTES
        {
            let id = self
                .snapshots
                .iter()
                .chain(&self.pages)
                .find(|entry| !self.retained.contains(&entry.descriptor.result_id))
                .map(|entry| entry.descriptor.result_id.clone());
            let Some(id) = id else {
                break;
            };
            self.snapshots
                .retain(|entry| entry.descriptor.result_id != id);
            self.pages.retain(|entry| entry.descriptor.result_id != id);
        }
        loop {
            let unretained = self
                .snapshots
                .iter()
                .filter(|entry| !self.retained.contains(&entry.descriptor.result_id));
            let count = unretained.clone().count();
            if count <= SNAPSHOT_LIMIT
                && (count <= 1 || unretained.map(snapshot_size).sum::<usize>() <= SNAPSHOT_BYTES)
            {
                break;
            }
            if let Some(index) = self
                .snapshots
                .iter()
                .position(|entry| !self.retained.contains(&entry.descriptor.result_id))
            {
                self.snapshots.remove(index);
            } else {
                break;
            }
        }
    }

    pub fn remove(&mut self, token: &str) {
        self.snapshots
            .retain(|snapshot| snapshot.descriptor.token != token);
    }

    pub fn remove_edit_for_page(&mut self, token: &str) {
        self.snapshots.retain(|snapshot| {
            snapshot
                .page
                .as_ref()
                .is_none_or(|page| page.token != token)
        });
    }
}

pub(super) fn metadata_size(snapshot: &Snapshot) -> usize {
    std::mem::size_of::<Snapshot>()
        + snapshot.sql.capacity()
        + snapshot.bound_sql.as_ref().map_or(0, String::capacity)
        + snapshot.search_path.capacity()
        + snapshot.relation.capacity()
        + snapshot.descriptor.token.capacity()
        + snapshot.descriptor.result_id.capacity()
        + snapshot.descriptor.schema.capacity()
        + snapshot.descriptor.table.capacity()
        + snapshot.descriptor.columns.capacity() * std::mem::size_of::<GridColumn>()
        + snapshot
            .descriptor
            .columns
            .iter()
            .map(|column| {
                column.name.capacity()
                    + column.data_type.capacity()
                    + column
                        .enum_values
                        .iter()
                        .map(String::capacity)
                        .sum::<usize>()
            })
            .sum::<usize>()
        + snapshot.attributes.capacity() * std::mem::size_of::<Attribute>()
        + snapshot
            .attributes
            .iter()
            .map(|attribute| {
                attribute.column.name.capacity()
                    + attribute.sql_type.capacity()
                    + attribute.column.data_type.capacity()
                    + attribute
                        .column
                        .enum_values
                        .iter()
                        .map(String::capacity)
                        .sum::<usize>()
            })
            .sum::<usize>()
        + snapshot.labels.capacity() * std::mem::size_of::<String>()
        + snapshot.labels.iter().map(String::capacity).sum::<usize>()
        + snapshot.page.as_ref().map_or(0, |page| {
            page.token.capacity()
                + page.sort.capacity() * std::mem::size_of::<GridSort>()
                + page.filters.capacity() * std::mem::size_of::<GridFilter>()
                + page
                    .filters
                    .iter()
                    .map(|filter| {
                        filter.value.as_ref().map_or(0, String::capacity)
                            + filter.upper.as_ref().map_or(0, String::capacity)
                    })
                    .sum::<usize>()
        })
}

fn snapshot_size(snapshot: &Snapshot) -> usize {
    metadata_size(snapshot)
        + snapshot.rows.capacity() * std::mem::size_of::<Vec<Value>>()
        + snapshot
            .rows
            .iter()
            .map(|row| {
                row.capacity() * std::mem::size_of::<Value>()
                    + row
                        .iter()
                        .map(|value| match value {
                            Value::String(text) => text.capacity(),
                            _ => 0,
                        })
                        .sum::<usize>()
            })
            .sum::<usize>()
}
