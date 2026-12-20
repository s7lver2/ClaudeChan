/// Convierte "1h30m", "45s", "2h" o "90m" en segundos. Acepta h, m y s en ese orden, cada una como mucho una vez.
/// Devuelve None si el texto está vacío, trae unidades desconocidas o no sigue ese formato.
pub fn parse_duracion(_s: &str) -> Option<u64> {
    todo!()
}

/// "Hola Mundo!" -> "hola-mundo". Minúsculas ASCII, solo letras y dígitos, separados por un único guion,
/// sin guiones al principio ni al final. "Rust 2024" -> "rust-2024".
pub fn slug(_s: &str) -> String {
    todo!()
}

/// 3725 -> "1h 2m 5s", 61 -> "1m 1s", 3600 -> "1h", 0 -> "0s". Omite las unidades que valgan cero.
pub fn formatear(_seg: u64) -> String {
    todo!()
}
