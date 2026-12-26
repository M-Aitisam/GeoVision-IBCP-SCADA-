import 'package:material_ui/material_ui.dart';

const _green = Color(0xFF16A34A);
const _yellow = Color(0xFFEAB308);
const _orange = Color(0xFFF97316);
const _red = Color(0xFFDC2626);
const _darkRed = Color(0xFF7F1D1D);
const _blue = Color(0xFF2563EB);
const _grey = Color(0xFF64748B);

/// A coloured dot with its meaning in words.
class SeverityBadge extends StatelessWidget {
  const SeverityBadge._(this.label, this.color);

  /// CRITICAL, WARNING, ADVISORY, WATCH.
  factory SeverityBadge.alert(String severity) => SeverityBadge._(
        severity,
        switch (severity) { 'CRITICAL' => _red, 'WARNING' => _orange, 'ADVISORY' => _yellow, 'WATCH' => _blue, _ => _grey },
      );

  /// low, moderate, high, critical.
  factory SeverityBadge.report(String severity) => SeverityBadge._(
        severity[0].toUpperCase() + severity.substring(1),
        switch (severity) { 'low' => _green, 'moderate' => _yellow, 'high' => _orange, 'critical' => _red, _ => _grey },
      );

  /// Normal, Watch, Moderate, Severe, Extreme.
  factory SeverityBadge.drought(String level) => SeverityBadge._(
        level,
        switch (level) { 'Normal' => _green, 'Watch' => _yellow, 'Moderate' => _orange, 'Severe' => _red, 'Extreme' => _darkRed, _ => _grey },
      );

  /// Where a report stands (verification_status).
  factory SeverityBadge.status(String status) => switch (status) {
        'pending_operator' => const SeverityBadge._('Pending', _yellow),
        'in_review' => const SeverityBadge._('In review', _blue),
        'escalated_to_admin' => const SeverityBadge._('With admin', _orange),
        'confirmed' => const SeverityBadge._('Confirmed', _green),
        'rejected' => const SeverityBadge._('Rejected', _red),
        'resolved' => const SeverityBadge._('Closed', _grey),
        _ => SeverityBadge._(status, _grey),
      };

  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
        decoration: BoxDecoration(
          color: color.withAlpha(30),
          border: Border.all(color: color.withAlpha(140)),
          borderRadius: BorderRadius.circular(8),
        ),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Container(width: 8, height: 8, decoration: BoxDecoration(color: color, shape: BoxShape.circle)),
          const SizedBox(width: 6),
          Text(label, style: Theme.of(context).textTheme.labelMedium),
        ]),
      );
}
