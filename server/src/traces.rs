//! GPS traces (GPX, TCX, FIT, possibly gzip-compressed): read into points, then into the figures
//! an entry keeps (distance, duration, elevation gain). The same recipe as the app's own reading
//! (`app/src/lib/io/track.ts`), so a trace gives the same numbers whichever side read it.

use crate::db::Row;
use crate::AppState;
use chrono::DateTime;
use fitparser::profile::MesgNum;
use fitparser::Value;
use serde_json::json;
use std::io::Read;

/// A decompressed trace is never larger than an attached file may be.
pub const MAX_INFLATED: u64 = 25 * 1024 * 1024;
/// Elevation changes under this many metres are GPS noise, not climbing.
const NOISE: f64 = 3.0;
const EARTH: f64 = 6_371_008.8;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Gpx,
    Tcx,
    Fit,
}

impl Format {
    pub fn as_str(self) -> &'static str {
        match self {
            Format::Gpx => "gpx",
            Format::Tcx => "tcx",
            Format::Fit => "fit",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Point {
    pub lat: f64,
    pub lon: f64,
    pub ele: Option<f64>,
    /// Epoch milliseconds.
    pub time: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct Trace {
    pub format: Format,
    pub name: Option<String>,
    pub points: Vec<Point>,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum TraceError {
    #[error("not a GPX, TCX or FIT trace")]
    Unsupported,
    #[error("the trace holds no position")]
    Empty,
    #[error("the file inflates past the limit")]
    TooBig,
}

pub fn is_gzip(b: &[u8]) -> bool {
    b.len() > 2 && b[0] == 0x1f && b[1] == 0x8b
}

/// Inflates a gzip file, giving up past `limit` bytes (a gzip bomb).
pub fn gunzip(b: &[u8], limit: u64) -> Result<Vec<u8>, TraceError> {
    let mut out = Vec::new();
    flate2::read::GzDecoder::new(b)
        .take(limit + 1)
        .read_to_end(&mut out)
        .map_err(|_| TraceError::Unsupported)?;
    if out.len() as u64 > limit {
        return Err(TraceError::TooBig);
    }
    Ok(out)
}

/// What a trace file is, from its first bytes.
pub fn format_of(b: &[u8]) -> Option<Format> {
    if b.len() >= 12 && &b[8..12] == b".FIT" {
        return Some(Format::Fit);
    }
    let head = String::from_utf8_lossy(&b[..b.len().min(2048)]);
    if head.contains("<gpx") {
        Some(Format::Gpx)
    } else if head.contains("<TrainingCenterDatabase") {
        Some(Format::Tcx)
    } else {
        None
    }
}

/// Reads a trace file (inflating it first when it is gzip-compressed). Gives the inflated bytes too,
/// since that is what gets kept.
pub fn read(bytes: &[u8]) -> Result<(Vec<u8>, Trace), TraceError> {
    let data = if is_gzip(bytes) {
        gunzip(bytes, MAX_INFLATED)?
    } else {
        bytes.to_vec()
    };
    let trace = parse(&data)?;
    Ok((data, trace))
}

pub fn parse(data: &[u8]) -> Result<Trace, TraceError> {
    let format = format_of(data).ok_or(TraceError::Unsupported)?;
    let (name, points) = match format {
        Format::Fit => (None, parse_fit(data)?),
        Format::Gpx | Format::Tcx => {
            let text = std::str::from_utf8(data).map_err(|_| TraceError::Unsupported)?;
            let doc = roxmltree::Document::parse(text).map_err(|_| TraceError::Unsupported)?;
            if format == Format::Gpx {
                parse_gpx(&doc)
            } else {
                (None, parse_tcx(&doc))
            }
        }
    };
    if points.is_empty() {
        return Err(TraceError::Empty);
    }
    Ok(Trace {
        format,
        name,
        points,
    })
}

fn num(s: Option<&str>) -> Option<f64> {
    s.and_then(|s| s.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite())
}

fn time(s: Option<&str>) -> Option<i64> {
    s.and_then(|s| DateTime::parse_from_rfc3339(s.trim()).ok())
        .map(|d| d.timestamp_millis())
}

fn child_text<'a>(n: roxmltree::Node<'a, 'a>, name: &str) -> Option<&'a str> {
    n.children()
        .find(|c| c.is_element() && c.tag_name().name() == name)
        .and_then(|c| c.text())
}

fn descendant_text<'a>(n: roxmltree::Node<'a, 'a>, name: &str) -> Option<&'a str> {
    n.descendants()
        .find(|c| c.is_element() && c.tag_name().name() == name)
        .and_then(|c| c.text())
}

fn parse_gpx(doc: &roxmltree::Document) -> (Option<String>, Vec<Point>) {
    let read_all = |tag: &str| -> Vec<Point> {
        doc.descendants()
            .filter(|n| n.is_element() && n.tag_name().name() == tag)
            .filter_map(|n| {
                Some(Point {
                    lat: num(n.attribute("lat"))?,
                    lon: num(n.attribute("lon"))?,
                    ele: num(child_text(n, "ele")),
                    time: time(child_text(n, "time")),
                })
            })
            .collect()
    };
    let mut points = read_all("trkpt");
    // A route (no recorded track) is still worth drawing.
    if points.is_empty() {
        points = read_all("rtept");
    }
    let name = doc
        .descendants()
        .find(|n| n.is_element() && matches!(n.tag_name().name(), "trk" | "rte"))
        .and_then(|n| child_text(n, "name"))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    (name, points)
}

fn parse_tcx(doc: &roxmltree::Document) -> Vec<Point> {
    doc.descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == "Trackpoint")
        .filter_map(|n| {
            // A point with no position (an indoor lap) is skipped.
            let pos = n
                .descendants()
                .find(|c| c.is_element() && c.tag_name().name() == "Position")?;
            Some(Point {
                lat: num(descendant_text(pos, "LatitudeDegrees"))?,
                lon: num(descendant_text(pos, "LongitudeDegrees"))?,
                ele: num(child_text(n, "AltitudeMeters")),
                time: time(child_text(n, "Time")),
            })
        })
        .collect()
}

fn parse_fit(data: &[u8]) -> Result<Vec<Point>, TraceError> {
    let records = fitparser::from_bytes(data).map_err(|_| TraceError::Unsupported)?;
    let f64_of = |v: &Value| -> Option<f64> { v.clone().try_into().ok() };
    // Positions are written in semicircles (2^31 of them make 180 degrees).
    let degrees = |v: &Value| -> Option<f64> {
        match v {
            Value::SInt32(n) => Some(f64::from(*n) * 180.0 / 2f64.powi(31)),
            other => f64_of(other),
        }
    };
    let mut points = Vec::new();
    for r in records.iter().filter(|r| r.kind() == MesgNum::Record) {
        let (mut lat, mut lon, mut ele, mut t) = (None, None, None, None);
        for f in r.fields() {
            match f.name() {
                "position_lat" => lat = degrees(f.value()),
                "position_long" => lon = degrees(f.value()),
                "enhanced_altitude" => ele = f64_of(f.value()),
                "altitude" if ele.is_none() => ele = f64_of(f.value()),
                "timestamp" => {
                    if let Value::Timestamp(d) = f.value() {
                        t = Some(d.timestamp_millis());
                    }
                }
                _ => {}
            }
        }
        if let (Some(lat), Some(lon)) = (lat, lon) {
            if lat.abs() <= 90.0 && lon.abs() <= 180.0 {
                points.push(Point {
                    lat,
                    lon,
                    ele,
                    time: t,
                });
            }
        }
    }
    Ok(points)
}

/// Great-circle distance in metres.
pub fn haversine(a: &Point, b: &Point) -> f64 {
    let (la, lb) = (a.lat.to_radians(), b.lat.to_radians());
    let dlat = lb - la;
    let dlon = (b.lon - a.lon).to_radians();
    let h = (dlat / 2.0).sin().powi(2) + la.cos() * lb.cos() * (dlon / 2.0).sin().powi(2);
    2.0 * EARTH * h.sqrt().min(1.0).asin()
}

#[derive(Debug, Clone, PartialEq)]
pub struct Stats {
    pub distance_m: f64,
    pub ascent_m: f64,
    pub descent_m: f64,
    pub min_ele: Option<f64>,
    pub max_ele: Option<f64>,
    /// Between the first and last timed point.
    pub duration_ms: Option<i64>,
    pub start: Option<i64>,
}

pub fn stats(points: &[Point]) -> Stats {
    let mut s = Stats {
        distance_m: 0.0,
        ascent_m: 0.0,
        descent_m: 0.0,
        min_ele: None,
        max_ele: None,
        duration_ms: None,
        start: None,
    };
    let mut reference: Option<f64> = None;
    let (mut first, mut last) = (None, None);
    for (i, p) in points.iter().enumerate() {
        if i > 0 {
            s.distance_m += haversine(&points[i - 1], p);
        }
        if let Some(e) = p.ele {
            s.min_ele = Some(s.min_ele.map_or(e, |m| m.min(e)));
            s.max_ele = Some(s.max_ele.map_or(e, |m| m.max(e)));
            match reference {
                None => reference = Some(e),
                Some(r) if e - r >= NOISE => {
                    s.ascent_m += e - r;
                    reference = Some(e);
                }
                Some(r) if r - e >= NOISE => {
                    s.descent_m += r - e;
                    reference = Some(e);
                }
                _ => {}
            }
        }
        if let Some(t) = p.time {
            first.get_or_insert(t);
            last = Some(t);
        }
    }
    s.start = first;
    s.duration_ms = first.zip(last).map(|(a, b)| b - a);
    s
}

/// Id of the attachment made from a file: its event and its content.
pub fn attachment_id(event_id: &str, sha: &str) -> String {
    crate::name_uuid(&format!("lifelog-attachment\n{event_id}\n{sha}"))
}

fn mime_of(f: Format) -> &'static str {
    match f {
        Format::Gpx => "application/gpx+xml",
        Format::Tcx => "application/vnd.garmin.tcx+xml",
        Format::Fit => "application/vnd.ant.fit",
    }
}

/// What became of a file to attach.
pub enum Attached {
    /// Kept: the attachment row, for the caller to write.
    Row(Row),
    /// No room left for the user's files.
    Full,
    /// The person erased this file or its event for good: nothing is kept.
    Erased,
}

/// Keeps the file of a trace and gives the attachment row that ties it to an event. The row's id
/// comes from the event and the content, so attaching the same file again changes nothing.
pub async fn attach(
    state: &AppState,
    user_id: &str,
    event_id: &str,
    name: &str,
    format: Format,
    data: &[u8],
) -> anyhow::Result<Attached> {
    use sha2::{Digest, Sha256};
    let sha: String = Sha256::digest(data)
        .iter()
        .map(|x| format!("{x:02x}"))
        .collect();
    let id = attachment_id(event_id, &sha);
    if state.db.erased(user_id, &[&id, event_id]).await? {
        return Ok(Attached::Erased);
    }
    match crate::blobs::store(state, user_id, &sha, data).await {
        Ok(_) => {}
        Err(crate::error::AppError::QuotaFull) => return Ok(Attached::Full),
        Err(e) => anyhow::bail!("{e}"),
    }
    let row = [
        ("id", json!(id)),
        ("event_id", json!(event_id)),
        ("kind", json!("trace")),
        ("name", json!(name)),
        ("mime", json!(mime_of(format))),
        ("size", json!(data.len())),
        ("sha256", json!(sha)),
        ("thumb", serde_json::Value::Null),
        ("created_at", json!(crate::db::now())),
        ("updated_at", json!(state.hlc.now())),
        ("device_id", json!(crate::hlc::SERVER_DEVICE)),
    ];
    Ok(Attached::Row(
        row.into_iter().map(|(k, v)| (k.into(), v)).collect(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gpx() -> Vec<u8> {
        let pt = |lat: f64, ele: u32, min: u32| {
            format!(
                r#"<trkpt lat="{lat}" lon="2.0"><ele>{ele}</ele><time>2026-12-01T08:{min:02}:00Z</time></trkpt>"#
            )
        };
        format!(
            r#"<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Boucle</name><trkseg>{}{}{}{}</trkseg></trk></gpx>"#,
            pt(48.0, 100, 0), pt(48.001, 110, 5), pt(48.002, 111, 10), pt(48.003, 95, 15)
        )
        .into_bytes()
    }

    #[test]
    fn reads_a_gpx_track_and_measures_it() {
        let t = parse(&gpx()).unwrap();
        assert_eq!(
            (t.format, t.name.as_deref(), t.points.len()),
            (Format::Gpx, Some("Boucle"), 4)
        );
        let s = stats(&t.points);
        assert!((330.0..337.0).contains(&s.distance_m), "{}", s.distance_m);
        // 100 -> 110 counts; 110 -> 111 is noise; 111 -> 95 is a 15 m descent from the 110 reference.
        assert_eq!((s.ascent_m, s.descent_m), (10.0, 15.0));
        assert_eq!((s.min_ele, s.max_ele), (Some(95.0), Some(111.0)));
        assert_eq!(s.duration_ms, Some(15 * 60_000));
        assert_eq!(s.start, Some(1_796_112_000_000));
    }

    #[test]
    fn falls_back_to_a_route() {
        let t = parse(br#"<gpx><rte><name>Plan</name><rtept lat="1" lon="2"/><rtept lat="1.1" lon="2"><ele>5</ele></rtept></rte></gpx>"#).unwrap();
        assert_eq!(t.name.as_deref(), Some("Plan"));
        assert_eq!(
            t.points.iter().map(|p| p.ele).collect::<Vec<_>>(),
            vec![None, Some(5.0)]
        );
    }

    #[test]
    fn reads_a_tcx_and_skips_points_without_position() {
        let tcx = r#"<TrainingCenterDatabase><Activities><Activity><Lap><Track>
          <Trackpoint><Time>2026-12-01T08:00:00Z</Time><Position><LatitudeDegrees>48</LatitudeDegrees><LongitudeDegrees>2</LongitudeDegrees></Position><AltitudeMeters>50</AltitudeMeters></Trackpoint>
          <Trackpoint><Time>2026-12-01T08:01:00Z</Time></Trackpoint>
          <Trackpoint><Time>2026-12-01T08:02:00Z</Time><Position><LatitudeDegrees>48.001</LatitudeDegrees><LongitudeDegrees>2</LongitudeDegrees></Position></Trackpoint>
        </Track></Lap></Activity></Activities></TrainingCenterDatabase>"#;
        let t = parse(tcx.as_bytes()).unwrap();
        assert_eq!(
            (t.format, t.points.len(), t.points[0].ele, t.points[1].ele),
            (Format::Tcx, 2, Some(50.0), None)
        );
    }

    #[test]
    fn refuses_what_it_cannot_read() {
        assert_eq!(parse(b"hello").unwrap_err(), TraceError::Unsupported);
        assert_eq!(parse(b"<gpx><trk").unwrap_err(), TraceError::Unsupported);
        assert_eq!(
            parse(b"<gpx><trk><trkseg/></trk></gpx>").unwrap_err(),
            TraceError::Empty
        );
        // A DOCTYPE is refused (entity expansion).
        assert_eq!(
            parse(b"<!DOCTYPE x [<!ENTITY a \"b\">]><gpx/>").unwrap_err(),
            TraceError::Unsupported
        );
    }

    #[test]
    fn a_file_without_elevation_or_time_has_none() {
        let t = parse(br#"<gpx><trk><trkseg><trkpt lat="1" lon="1"/><trkpt lat="1" lon="1.001"/></trkseg></trk></gpx>"#).unwrap();
        let s = stats(&t.points);
        assert_eq!(
            (s.min_ele, s.duration_ms, s.start, s.ascent_m),
            (None, None, None, 0.0)
        );
    }

    fn gzip(b: &[u8]) -> Vec<u8> {
        use std::io::Write;
        let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        e.write_all(b).unwrap();
        e.finish().unwrap()
    }

    #[test]
    fn inflates_gzip_within_the_limit_only() {
        let (data, t) = read(&gzip(&gpx())).unwrap();
        assert_eq!(data, gpx());
        assert_eq!(t.points.len(), 4);
        let bomb = gzip(&vec![0u8; 200_000]);
        assert!(bomb.len() < 2_000);
        assert_eq!(gunzip(&bomb, 100_000).unwrap_err(), TraceError::TooBig);
        assert_eq!(gunzip(&bomb, 300_000).unwrap().len(), 200_000);
        assert_eq!(
            gunzip(&[0x1f, 0x8b, 1, 2, 3], 10).unwrap_err(),
            TraceError::Unsupported
        );
    }

    /// The CRC-16 of the FIT specification.
    fn fit_crc(data: &[u8]) -> u16 {
        const T: [u16; 16] = [
            0x0000, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401, 0xA001, 0x6C00, 0x7800,
            0xB401, 0x5000, 0x9C01, 0x8801, 0x4400,
        ];
        data.iter().fold(0u16, |mut crc, &b| {
            crc = (crc >> 4 & 0x0FFF) ^ T[(crc & 0xF) as usize] ^ T[(b & 0xF) as usize];
            (crc >> 4 & 0x0FFF) ^ T[(crc & 0xF) as usize] ^ T[(b >> 4 & 0xF) as usize]
        })
    }

    /// A tiny FIT writer (definition + data messages), the same one the app's tests use.
    fn fit(little: bool, points: &[(i64, f64, f64, f64)]) -> Vec<u8> {
        let u32b = |n: u32| {
            if little {
                n.to_le_bytes()
            } else {
                n.to_be_bytes()
            }
        };
        let i32b = |n: i32| {
            if little {
                n.to_le_bytes()
            } else {
                n.to_be_bytes()
            }
        };
        let u16b = |n: u16| {
            if little {
                n.to_le_bytes()
            } else {
                n.to_be_bytes()
            }
        };
        let mut body = vec![0x40, 0, if little { 0 } else { 1 }];
        body.extend(u16b(20));
        // record: timestamp(253,u32), lat(0,s32), lon(1,s32), altitude(2,u16)
        body.extend([4, 253, 4, 0x86, 0, 4, 0x85, 1, 4, 0x85, 2, 2, 0x84]);
        for &(t, lat, lon, ele) in points {
            body.push(0);
            body.extend(u32b((t - 631_065_600) as u32));
            body.extend(i32b((lat * 2f64.powi(31) / 180.0).round() as i32));
            body.extend(i32b((lon * 2f64.powi(31) / 180.0).round() as i32));
            body.extend(u16b(((ele + 500.0) * 5.0).round() as u16));
        }
        let mut out = vec![14, 0x20, 0, 0];
        out.extend((body.len() as u32).to_le_bytes());
        out.extend(b".FIT");
        out.extend(fit_crc(&out).to_le_bytes());
        out.extend(body);
        out.extend(fit_crc(&out).to_le_bytes());
        out
    }

    #[test]
    fn reads_a_fit_file_of_either_endianness() {
        let t0 = 1_796_112_000; // 2026-12-01T08:00:00Z
        let pts = [
            (t0, 48.0, 2.0, 100.0),
            (t0 + 60, 48.01, 2.0, 130.0),
            (t0 + 120, 48.02, 2.0, 90.0),
        ];
        for little in [true, false] {
            let b = fit(little, &pts);
            assert_eq!(format_of(&b), Some(Format::Fit));
            let t = parse(&b).unwrap();
            assert_eq!(t.points.len(), 3);
            assert!((t.points[1].lat - 48.01).abs() < 1e-5);
            assert!((t.points[0].ele.unwrap() - 100.0).abs() < 0.3);
            assert_eq!(t.points[2].time, Some((t0 + 120) * 1000));
        }
    }

    #[test]
    fn a_broken_fit_is_refused() {
        let mut b = fit(true, &[(1_796_112_000, 48.0, 2.0, 1.0)]);
        b.truncate(20);
        assert!(parse(&b).is_err());
    }
}
