//! Чистая логика без Tauri: попадание курсора в кота и пересчёт координат.

/// Прямоугольник в логических пикселях относительно окна с котом.
#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Deserialize, serde::Serialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    pub fn contains(&self, x: f64, y: f64) -> bool {
        self.width > 0.0
            && self.height > 0.0
            && x >= self.x
            && x <= self.x + self.width
            && y >= self.y
            && y <= self.y + self.height
    }
}

/// Переводит физические экранные координаты курсора в логические координаты окна.
pub fn to_window_logical(
    cursor: (f64, f64),
    window_origin: (f64, f64),
    scale_factor: f64,
) -> (f64, f64) {
    let scale = if scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    (
        (cursor.0 - window_origin.0) / scale,
        (cursor.1 - window_origin.1) / scale,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_rect_contains_nothing() {
        assert!(!Rect::default().contains(0.0, 0.0));
    }

    #[test]
    fn contains_edges_and_inside() {
        let r = Rect {
            x: 10.0,
            y: 20.0,
            width: 100.0,
            height: 50.0,
        };
        assert!(r.contains(10.0, 20.0));
        assert!(r.contains(60.0, 45.0));
        assert!(r.contains(110.0, 70.0));
        assert!(!r.contains(9.9, 45.0));
        assert!(!r.contains(60.0, 70.1));
    }

    #[test]
    fn converts_physical_to_logical() {
        assert_eq!(
            to_window_logical((300.0, 500.0), (100.0, 100.0), 2.0),
            (100.0, 200.0)
        );
        assert_eq!(
            to_window_logical((50.0, 60.0), (0.0, 0.0), 0.0),
            (50.0, 60.0)
        );
    }
}
