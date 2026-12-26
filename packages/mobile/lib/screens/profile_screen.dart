import 'package:material_ui/material_ui.dart';

import '../api/auth_api.dart';
import '../models/user.dart';
import '../widgets/loading.dart';

class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key, required this.onLoggedOut});

  final VoidCallback onLoggedOut;

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  bool _busy = false;

  Future<void> _logout() async {
    setState(() => _busy = true);
    await AuthApi.logout();
    widget.onLoggedOut();
  }

  @override
  Widget build(BuildContext context) => Column(children: [
        Expanded(
          child: LoadedList<User>(
            load: AuthApi.me,
            builder: (user) => [
              if (user.fullName != null) Text(user.fullName!, style: Theme.of(context).textTheme.headlineSmall),
              const SizedBox(height: 8),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                    InfoRow('Username', user.username),
                    InfoRow('Email', user.email),
                    InfoRow('Role', user.role == 'field_officer' ? 'Field officer' : user.role),
                    InfoRow('Assigned districts', [for (final d in user.districts) [d.name, if (d.province != null) d.province!].join(', ')].join('\n')),
                  ]),
                ),
              ),
            ],
          ),
        ),
        // Outside the list, so logging out works without a connection too.
        Padding(
          padding: const EdgeInsets.all(16),
          child: SizedBox(
            width: double.infinity,
            child: OutlinedButton.icon(onPressed: _busy ? null : _logout, icon: const Icon(Icons.logout), label: Text(_busy ? 'Logging out' : 'Log out')),
          ),
        ),
      ]);
}
