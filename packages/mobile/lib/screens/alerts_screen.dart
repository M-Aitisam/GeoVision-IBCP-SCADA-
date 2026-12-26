import 'package:material_ui/material_ui.dart';
import 'package:intl/intl.dart';

import '../api/officer_api.dart';
import '../models/alert.dart';
import '../widgets/loading.dart';
import '../widgets/severity_badge.dart';

class AlertsScreen extends StatefulWidget {
  const AlertsScreen({super.key});

  @override
  State<AlertsScreen> createState() => _AlertsScreenState();
}

class _AlertsScreenState extends State<AlertsScreen> {
  final _list = GlobalKey<LoadedListState<List<Alert>>>();

  static String _date(DateTime? d) => d == null ? '—' : DateFormat('d MMM yyyy').format(d);

  Future<void> _mark(Future<void> Function() request) async {
    try {
      await request();
      await _list.currentState?.reload();
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) => LoadedList<List<Alert>>(
        key: _list,
        load: OfficerApi.alerts,
        builder: (alerts) => [
          if (alerts.isEmpty) const Padding(padding: EdgeInsets.only(top: 96), child: Text('No open alerts in your districts.', textAlign: TextAlign.center)),
          if (alerts.any((a) => !a.read))
            Align(
              alignment: Alignment.centerRight,
              child: TextButton(onPressed: () => _mark(OfficerApi.markAllAlertsRead), child: const Text('Mark all read')),
            ),
          for (final a in alerts)
            Card(
              child: ListTile(
                title: Text(a.hazardLabel, style: TextStyle(fontWeight: a.read ? FontWeight.normal : FontWeight.bold)),
                subtitle: Text('${a.district}\n${_date(a.firstDetected)}${a.read ? '' : ' · unread'}'),
                trailing: SeverityBadge.alert(a.severity),
                onTap: () => _showDetail(a),
              ),
            ),
        ],
      );

  void _showDetail(Alert a) => showDialog<void>(
        context: context,
        builder: (context) => AlertDialog(
          title: Text(a.hazardLabel),
          content: SizedBox(
            width: double.maxFinite,
            child: SingleChildScrollView(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                SeverityBadge.alert(a.severity),
                const SizedBox(height: 8),
                InfoRow('Reason', a.reason),
                InfoRow('District', [a.district, if (a.province != null) a.province!].join(', ')),
                InfoRow('Status', a.status),
                InfoRow('Score', a.score == null ? null : '${a.score!.round()} of 100'),
                InfoRow('Confidence', a.confidence == null ? null : '${(a.confidence! * 100).round()}%'),
                InfoRow('First detected', _date(a.firstDetected)),
                InfoRow('Valid until', _date(a.expiresAt?.toLocal())),
                InfoRow('Alert ID', a.id),
              ]),
            ),
          ),
          actions: [
            if (!a.read)
              TextButton(
                onPressed: () {
                  Navigator.of(context).pop();
                  _mark(() => OfficerApi.markAlertRead(a.id));
                },
                child: const Text('Mark read'),
              ),
            TextButton(onPressed: () => Navigator.of(context).pop(), child: const Text('Close')),
          ],
        ),
      );
}
