#[path = "grid/edits.rs"]
mod edits;
#[path = "grid/identity.rs"]
mod identity;
mod support;
#[path = "grid/transactions.rs"]
mod transactions;

use fieldwork_lib::database::QueryResult;
use fieldwork_lib::grid::{GridCell, GridValue};

fn token(result: &QueryResult) -> String {
    result.statements[0]
        .edit
        .as_ref()
        .expect("editable table result")
        .token
        .clone()
}

fn value(column: usize, text: &str) -> GridCell {
    GridCell {
        column,
        value: GridValue::Value { value: text.into() },
    }
}
