pub fn parse_duracion(s: &str) -> Option<u64> {
    if s.is_empty() {
        return None;
    }
    let mut total = 0u64;
    let mut num = String::new();
    let mut ultimo = 0; // 1=h 2=m 3=s
    for c in s.chars() {
        if c.is_ascii_digit() {
            num.push(c);
        } else {
            let (rango, mult) = match c {
                'h' => (1, 3600),
                'm' => (2, 60),
                's' => (3, 1),
                _ => return None,
            };
            if num.is_empty() || rango <= ultimo {
                return None;
            }
            total += num.parse::<u64>().ok()? * mult;
            num.clear();
            ultimo = rango;
        }
    }
    if num.is_empty() { Some(total) } else { None }
}

pub fn slug(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    out
}

pub fn formatear(seg: u64) -> String {
    let (h, m, s) = (seg / 3600, seg % 3600 / 60, seg % 60);
    let mut p = Vec::new();
    if h > 0 { p.push(format!("{h}h")); }
    if m > 0 { p.push(format!("{m}m")); }
    if s > 0 || p.is_empty() { p.push(format!("{s}s")); }
    p.join(" ")
}
