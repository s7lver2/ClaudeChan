# Tarea

Crate de Rust `duracion`. Las tres funciones de `src/lib.rs` están con `todo!()`; sus comentarios dicen qué deben hacer.

Reglas para ir rápido (síguelas al pie de la letra):
- El único fichero que tocas es `src/lib.rs`. No leas ni explores nada más: lo que necesitas está en los comentarios de ese fichero.
- No compiles ni pruebes nada antes de escribir. Nada de «comprobar la línea base».
- Escribe las tres funciones **y** el módulo `#[cfg(test)]` con tests (casos de los comentarios y algunos bordes) en **una sola escritura** de `src/lib.rs`, no en varios parches.
- Ejecuta `timeout 120 cargo test` **una sola vez** al final. Si falla, corrige con un único parche y vuelve a ejecutarlo una vez.
- Escribe `informe.md` (tres líneas) y termina con la línea `ESTADO: DONE`.
