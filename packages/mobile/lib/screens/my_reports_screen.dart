import 'package:material_ui/material_ui.dart';
import 'package:intl/intl.dart';

import '../api/officer_api.dart';
import '../models/report.dart';
import '../widgets/loading.dart';
import '../widgets/severity_badge.dart';

class MyReportsScreen extends StatelessWidget {
  const MyReportsScreen({super.key});

  static String _date(DateTime? d) => d == null ? '—' : DateFormat('d MMM yyyy, HH:mm').format(d.toLocal());

  static List<Widget> _badges(Report r) => [
        SeverityBadge.status(r.status),
        if (r.severity != null) SeverityBadge.report(r.severity!),
      ];

  @override
  Widget build(BuildContext context) => LoadedList<List<Report>>(
        load: OfficerApi.reports,
        builder: (reports) => [
          if (reports.isEmpty) const Padding(padding: EdgeInsets.only(top: 96), child: Text('You have not sent a report yet.', textAlign: TextAlign.center)),
          for (final r in reports)
            Card(
              child: ListTile(
                title: Text(r.title),
                subtitle: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(_date(r.reportedAt)),
                  const SizedBox(height: 6),
                  Wrap(spacing: 6, runSpacing: 6, children: _badges(r)),
                ]),
                onTap: () => _showDetail(context, r),
              ),
            ),
          const SizedBox(height: 72), // clear of the New Report button
        ],
      );

  void _showDetail(BuildContext context, Report r) => showDialog<void>(
        context: context,
        builder: (context) => AlertDialog(
          title: Text(r.title),
          content: SizedBox(
            width: double.maxFinite,
            child: SingleChildScrollView(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Wrap(spacing: 6, runSpacing: 6, children: _badges(r)),
                const SizedBox(height: 8),
                InfoRow('Report ID', r.id),
                InfoRow('Category', reportCategories[r.category] ?? r.category?.replaceAll('_', ' ')),
                InfoRow('Observations', r.observation),
                InfoRow('Region', r.regionId),
                InfoRow('Location', r.locationDescription),
                InfoRow('Coordinates', r.latitude == null || r.longitude == null ? null : '${r.latitude}, ${r.longitude}'),
                InfoRow('Observed', _date(r.observedAt)),
                InfoRow('Submitted', _date(r.reportedAt)),
                InfoRow('Photos', '${r.photoCount}'),
                if (r.operatorNote != null) InfoRow('Operator note', r.operatorNote),
                if (r.adminNote != null) InfoRow('Administrator note', r.adminNote),
              ]),
            ),
          ),
          actions: [TextButton(onPressed: () => Navigator.of(context).pop(), child: const Text('Close'))],
        ),
      );
}
