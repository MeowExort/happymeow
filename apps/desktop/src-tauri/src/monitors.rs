//! Несколько мониторов. Окно кота всегда занимает один монитор целиком, а когда кот
//! уходит за край экрана к соседнему монитору (или его перетаскивают туда мышью),
//! окно переезжает на этот монитор. Так кот один, а живёт на любом экране.

/// Прямоугольник монитора в физических пикселях рабочего стола.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Area {
    fn right(&self) -> i32 {
        self.x + self.width
    }
    fn bottom(&self) -> i32 {
        self.y + self.height
    }
    pub fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x as f64
            && x < self.right() as f64
            && y >= self.y as f64
            && y < self.bottom() as f64
    }
    fn vertical_overlap(&self, other: &Area) -> i32 {
        (self.bottom().min(other.bottom()) - self.y.max(other.y)).max(0)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Left,
    Right,
}

/// Допуск, с которым края мониторов считаются соприкасающимися (бывают зазоры в пару пикселей).
const TOUCH: i32 = 8;

/// Соседний монитор слева или справа: край к краю и хотя бы частично на той же высоте.
/// Если таких несколько, берём тот, что больше всего перекрывается по высоте.
pub fn neighbor(monitors: &[Area], current: usize, side: Side) -> Option<usize> {
    let cur = monitors.get(current)?;
    monitors
        .iter()
        .enumerate()
        .filter(|(i, _)| *i != current)
        .filter(|(_, m)| match side {
            Side::Right => (m.x - cur.right()).abs() <= TOUCH,
            Side::Left => (m.right() - cur.x).abs() <= TOUCH,
        })
        .map(|(i, m)| (i, cur.vertical_overlap(m)))
        .filter(|(_, overlap)| *overlap > 0)
        .max_by_key(|(_, overlap)| *overlap)
        .map(|(i, _)| i)
}

/// Монитор, на котором точка (физические пиксели).
pub fn at_point(monitors: &[Area], x: f64, y: f64) -> Option<usize> {
    monitors.iter().position(|m| m.contains(x, y))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn area(x: i32, y: i32, width: i32, height: i32) -> Area {
        Area {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn finds_side_neighbors() {
        // Ноутбук слева, большой монитор справа и чуть выше.
        let ms = [area(0, 200, 1920, 1080), area(1920, 0, 2560, 1440)];
        assert_eq!(neighbor(&ms, 0, Side::Right), Some(1));
        assert_eq!(neighbor(&ms, 0, Side::Left), None);
        assert_eq!(neighbor(&ms, 1, Side::Left), Some(0));
        assert_eq!(neighbor(&ms, 1, Side::Right), None);
    }

    #[test]
    fn monitor_above_is_not_a_side_neighbor() {
        let ms = [area(0, 0, 1920, 1080), area(0, -1080, 1920, 1080)];
        assert_eq!(neighbor(&ms, 0, Side::Right), None);
        assert_eq!(neighbor(&ms, 0, Side::Left), None);
    }

    #[test]
    fn point_lookup() {
        let ms = [area(0, 0, 1920, 1080), area(-1280, 0, 1280, 1024)];
        assert_eq!(at_point(&ms, -10.0, 500.0), Some(1));
        assert_eq!(at_point(&ms, 100.0, 100.0), Some(0));
        assert_eq!(at_point(&ms, 5000.0, 100.0), None);
    }
}
