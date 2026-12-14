import CoreLocation
import MapKit
import SwiftUI

struct RecordView: View {
  let recorder: LocationRecorder
  @State private var day = Calendar.current.startOfDay(for: .now)
  @State private var selection: String?
  @State private var camera: MapCameraPosition = .automatic
  @State private var segments: [TimelineSegment] = []
  @State private var confirmingDelete = false
  @State private var choosingDay = false

  private var dayKey: String { LocationObservation.dayKey(for: day, in: .current) }
  private var isToday: Bool { Calendar.current.isDateInToday(day) }

  var body: some View {
    NavigationStack {
      VStack(spacing: 0) {
        status.padding(.horizontal).padding(.vertical, 8)
        Map(position: $camera, selection: $selection) {
          ForEach(segments) { segment in
            switch segment.kind {
            case .move:
              MapPolyline(coordinates: segment.coordinates)
                .stroke(
                  segment.id == selection
                    ? Color.orange : (segment.lowPower ? Color.gray : Color.blue),
                  lineWidth: segment.id == selection ? 6 : 4)
            case .stay(let confirmed):
              if let center = segment.center {
                Annotation(
                  segment.start.formatted(date: .omitted, time: .shortened), coordinate: center
                ) {
                  Circle()
                    .fill(
                      segment.id == selection ? Color.orange : (confirmed ? Color.blue : Color.gray)
                    )
                    .frame(width: 14, height: 14)
                    .overlay(Circle().stroke(.white, lineWidth: 2))
                }
                .tag(segment.id)
              }
            case .gap, .off:
              EmptyMapContent()
            }
          }
        }
        .frame(minHeight: 240)
        List(segments) { segment in
          Button {
            select(segment)
          } label: {
            SegmentRow(segment: segment)
          }
          .listRowBackground(segment.id == selection ? Color.orange.opacity(0.15) : nil)
        }
        .listStyle(.plain)
        .overlay {
          if segments.isEmpty {
            ContentUnavailableView("この日の記録はありません", systemImage: "location.slash")
          }
        }
      }
      .navigationTitle("記録")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItemGroup(placement: .topBarLeading) {
          Button("前の日", systemImage: "chevron.left") { moveDay(-1) }
          Button {
            choosingDay = true
          } label: {
            Text(day.formatted(.dateTime.month().day().weekday())).font(.headline)
          }
          .accessibilityHint("日付を選びます")
          Button("次の日", systemImage: "chevron.right") { moveDay(1) }.disabled(isToday)
        }
        ToolbarItemGroup(placement: .primaryAction) {
          if recorder.store.hasFile(for: dayKey) {
            ShareLink(item: recorder.store.fileURL(for: dayKey)) {
              Label("この日の記録を書き出す", systemImage: "square.and.arrow.up")
            }
            Button("この日の記録を削除", systemImage: "trash", role: .destructive) {
              confirmingDelete = true
            }
          }
        }
        ToolbarItem(placement: .primaryAction) { SettingsButton() }
      }
      .sheet(isPresented: $choosingDay) { DayPickerSheet(day: $day) }
      .confirmationDialog(
        "この日の記録を削除しますか？", isPresented: $confirmingDelete, titleVisibility: .visible
      ) {
        Button("削除", role: .destructive) { recorder.deleteLog(day: dayKey) }
      }
      .onChange(of: selection) { _, id in
        if let segment = segments.first(where: { $0.id == id }) { focus(on: segment) }
      }
      .onChange(of: recorder.revision) { reload() }
      .onChange(of: day) {
        selection = nil
        reload()
        camera = .automatic
      }
      .task {
        reload()
        // 記録が更新されなくても、現在時刻までの「記録なし」を更新する
        while !Task.isCancelled {
          do { try await Task.sleep(for: .seconds(60)) } catch { return }
          reload()
        }
      }
    }
  }

  private var status: some View {
    VStack(alignment: .leading, spacing: 4) {
      Toggle(
        "記録",
        isOn: Binding(
          get: { recorder.isRecording },
          set: { $0 ? recorder.start() : recorder.stop() }))
      Text(lastObservationText).font(.caption).foregroundStyle(.secondary)
      ForEach(recorder.warnings, id: \.self) { warning in
        Text(warning.message).font(.caption).foregroundStyle(.orange)
      }
      if recorder.warnings.contains(where: \.canBeFixedInSettings) {
        OpenAppSettingsButton().font(.caption)
      }
      if recorder.isRecording && ProcessInfo.processInfo.isLowPowerModeEnabled {
        Text("低電力モードです。記録の頻度が下がることがあります。").font(.caption).foregroundStyle(.orange)
      }
      if !recorder.error.isEmpty { Text(recorder.error).font(.caption).foregroundStyle(.red) }
    }
  }

  private var lastObservationText: String {
    guard let last = recorder.lastObservationAt else { return "最終観測: まだありません" }
    let mode = recorder.trackingMode == .moving ? "移動中の測位" : "滞在中の監視"
    return
      "最終観測: \(last.formatted(date: .abbreviated, time: .standard))・\(recorder.isRecording ? mode : "停止中")"
  }

  private func moveDay(_ offset: Int) {
    if let next = Calendar.current.date(byAdding: .day, value: offset, to: day) { day = next }
  }

  private func reload() {
    let until =
      isToday ? Date() : (Calendar.current.date(byAdding: .day, value: 1, to: day) ?? day)
    segments = LocationTimeline.segments(
      from: recorder.store.observations(on: dayKey),
      earlier: recorder.store.observationsBefore(dayKey),
      dayStart: day, until: until)
    if let selection, !segments.contains(where: { $0.id == selection }) { self.selection = nil }
  }

  private func select(_ segment: TimelineSegment) {
    selection = segment.id
    focus(on: segment)
  }

  private func focus(on segment: TimelineSegment) {
    guard !segment.coordinates.isEmpty else { return }
    let latitudes = segment.coordinates.map(\.latitude)
    let longitudes = segment.coordinates.map(\.longitude)
    guard let minLat = latitudes.min(), let maxLat = latitudes.max(), let minLon = longitudes.min(),
      let maxLon = longitudes.max()
    else { return }
    let center = CLLocationCoordinate2D(
      latitude: (minLat + maxLat) / 2, longitude: (minLon + maxLon) / 2)
    let span = MKCoordinateSpan(
      latitudeDelta: max((maxLat - minLat) * 1.4, 0.004),
      longitudeDelta: max((maxLon - minLon) * 1.4, 0.004))
    withAnimation { camera = .region(MKCoordinateRegion(center: center, span: span)) }
  }
}

private struct DayPickerSheet: View {
  @Binding var day: Date
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      DatePicker(
        "日付",
        selection: Binding(
          get: { day }, set: { day = Calendar.current.startOfDay(for: $0) }),
        in: ...Date.now, displayedComponents: .date
      )
      .datePickerStyle(.graphical)
      .padding()
      .navigationTitle("日付を選ぶ")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) { Button("完了") { dismiss() } }
      }
    }
    .presentationDetents([.medium])
  }
}

private struct SegmentRow: View {
  @ScaledMetric(relativeTo: .body) private var timeWidth = 56
  let segment: TimelineSegment

  var body: some View {
    HStack(alignment: .firstTextBaseline) {
      Text(segment.start.formatted(date: .omitted, time: .shortened))
        .font(.body.monospacedDigit()).frame(width: timeWidth, alignment: .leading)
      VStack(alignment: .leading, spacing: 2) {
        Text(title).foregroundStyle(
          segment.kind == .gap || segment.kind == .off ? .secondary : .primary)
        Text(detail).font(.caption).foregroundStyle(.secondary)
      }
      Spacer()
      if segment.lowPower {
        Text("低電力").font(.caption2).padding(.horizontal, 6).padding(.vertical, 2)
          .background(Color.gray.opacity(0.2), in: Capsule())
      }
    }
  }

  private var title: String {
    switch segment.kind {
    case .stay(confirmed: true): "滞在"
    case .stay(confirmed: false): "滞在（未確定）"
    case .move: "移動"
    case .gap: "記録なし"
    case .off: "記録オフ"
    }
  }

  private var detail: String {
    let minutes = Int(segment.end.timeIntervalSince(segment.start) / 60)
    let duration = minutes >= 60 ? "\(minutes / 60)時間\(minutes % 60)分" : "\(minutes)分"
    return "\(segment.end.formatted(date: .omitted, time: .shortened))まで・\(duration)"
  }
}
