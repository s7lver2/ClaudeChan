use duracion::*;

#[test]
fn parse_basico() {
    assert_eq!(parse_duracion("1h30m"), Some(5400));
    assert_eq!(parse_duracion("45s"), Some(45));
    assert_eq!(parse_duracion("2h"), Some(7200));
    assert_eq!(parse_duracion("90m"), Some(5400));
    assert_eq!(parse_duracion("1h1m1s"), Some(3661));
}

#[test]
fn parse_invalido() {
    assert_eq!(parse_duracion(""), None);
    assert_eq!(parse_duracion("abc"), None);
    assert_eq!(parse_duracion("1x"), None);
    assert_eq!(parse_duracion("30m1h"), None);
    assert_eq!(parse_duracion("1h1h"), None);
    assert_eq!(parse_duracion("12"), None);
}

#[test]
fn slug_casos() {
    assert_eq!(slug("Hola Mundo!"), "hola-mundo");
    assert_eq!(slug("Rust 2024"), "rust-2024");
    assert_eq!(slug("  a--b  "), "a-b");
    assert_eq!(slug("!!!"), "");
    assert_eq!(slug("X"), "x");
}

#[test]
fn formatear_casos() {
    assert_eq!(formatear(3725), "1h 2m 5s");
    assert_eq!(formatear(61), "1m 1s");
    assert_eq!(formatear(3600), "1h");
    assert_eq!(formatear(0), "0s");
    assert_eq!(formatear(60), "1m");
    assert_eq!(formatear(86399), "23h 59m 59s");
}
