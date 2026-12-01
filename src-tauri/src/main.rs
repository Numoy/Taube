fn main() {
    let arguments = std::env::args().skip(1).collect::<Vec<_>>();
    if arguments.first().map(String::as_str) == Some("--import-datagrip-projects") {
        match fieldwork_lib::import_all_datagrip_projects() {
            Ok(report) => match serde_json::to_string(&report) {
                Ok(report) => println!("{report}"),
                Err(_) => {
                    eprintln!("The project import report could not be encoded.");
                    std::process::exit(1);
                }
            },
            Err(error) => {
                eprintln!("{error}");
                std::process::exit(1);
            }
        }
        return;
    }
    if arguments.first().map(String::as_str) == Some("--import-datagrip-passwords") {
        match fieldwork_lib::migrate_datagrip_passwords(&arguments[1..]) {
            Ok(report) => match serde_json::to_string(&report) {
                Ok(report) => println!("{report}"),
                Err(_) => {
                    eprintln!("The credential transfer report could not be encoded.");
                    std::process::exit(1);
                }
            },
            Err(error) => {
                eprintln!("{error}");
                std::process::exit(1);
            }
        }
        return;
    }
    if arguments.first().map(String::as_str) == Some("--mcp") {
        if let Err(error) = fieldwork_lib::serve_mcp() {
            eprintln!("{error}");
            std::process::exit(1);
        }
        return;
    }
    fieldwork_lib::run();
}
