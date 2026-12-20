use duracion::*;

#[test]
fn ejemplo_parse() {
    assert_eq!(parse_duracion("45s"), Some(45));
}

#[test]
fn ejemplo_formatear() {
    assert_eq!(formatear(61), "1m 1s");
}
